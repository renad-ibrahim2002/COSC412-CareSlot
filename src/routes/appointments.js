const express = require('express');
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize, APPOINTMENT_PROJECTION } = require('../middleware/rbac');
const { validate, schemas } = require('../middleware/validate');
const { bookAppointment, rescheduleAppointment, cancelAppointment } = require('../services/booking');
const { audit } = require('../utils/audit');
const { encryptDiagnosis, decryptVisitNotes } = require('../utils/fieldEncryption');
const { badRequest, notFound } = require('../utils/httpError');

const router = express.Router();
router.use(authenticate);

// Ownership filter added to every query, so a patient or doctor can never even
// match someone else's appointment (they get 404, not 403, which also avoids
// revealing that the record exists).
function ownership(user) {
  if (user.role === 'patient') return { patientId: user.patientId };
  if (user.role === 'doctor') return { doctorId: user.doctorId };
  return {}; // receptionist, admin: all appointments (medical fields projected out)
}

// POST /api/appointments   (patient books for self; receptionist books for any patient)
router.post('/', authorize('patient', 'receptionist'), validate('body', schemas.book), async (req, res) => {
  let patientId;
  if (req.user.role === 'patient') patientId = req.user.patientId; // body.patientId ignored
  else if (!req.body.patientId) throw badRequest('patientId is required');
  else patientId = req.body.patientId;

  const appt = await bookAppointment({ slotId: req.body.slotId, patientId, reason: req.body.reason, actor: req.user });
  res.status(201).json(appt);
});

// GET /api/appointments?date=&status=   (all roles, scoped by ownership)
router.get('/', authorize('admin', 'doctor', 'receptionist', 'patient'),
  validate('query', schemas.appointmentList), async (req, res) => {
    const { date, status } = req.valid.query;
    const filter = { ...ownership(req.user) };
    if (status) filter.status = status;
    if (date) {
      const d = new Date(date);
      const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      filter.start = { $gte: from, $lt: new Date(from.getTime() + 86400000) };
    }
    const rows = await getDb().collection('appointments')
      .find(filter, { projection: APPOINTMENT_PROJECTION[req.user.role] })
      .sort({ start: req.user.role === 'patient' ? -1 : 1 }).limit(200).toArray();
    res.json(await decryptVisitNotes(rows));
  });

// GET /api/appointments/:id
router.get('/:id', validate('params', schemas.idParam), async (req, res) => {
  const appt = await getDb().collection('appointments').findOne(
    { _id: new ObjectId(req.valid.params.id), ...ownership(req.user) },
    { projection: APPOINTMENT_PROJECTION[req.user.role] }
  );
  if (!appt) throw notFound('Appointment not found');
  res.json(await decryptVisitNotes(appt));
});

// PATCH /api/appointments/:id/reschedule   (patient own, receptionist) - transaction
router.patch('/:id/reschedule', authorize('patient', 'receptionist'), validate('params', schemas.idParam),
  validate('body', schemas.reschedule), async (req, res) => {
    const r = await rescheduleAppointment({
      appointmentId: req.valid.params.id, newSlotId: req.body.newSlotId, actor: req.user, ownershipFilter: ownership(req.user),
    });
    res.json(r);
  });

// PATCH /api/appointments/:id/cancel   (patient own, receptionist) - soft delete, transaction
router.patch('/:id/cancel', authorize('patient', 'receptionist'), validate('params', schemas.idParam), async (req, res) => {
  const r = await cancelAppointment({ appointmentId: req.valid.params.id, actor: req.user, ownershipFilter: ownership(req.user) });
  res.json(r);
});

// Simple single-document status changes (atomic without a transaction).
async function changeStatus(req, from, to, action, extra = {}) {
  const r = await getDb().collection('appointments').findOneAndUpdate(
    { _id: new ObjectId(req.valid.params.id), status: { $in: from }, ...ownership(req.user) },
    { $set: { status: to, updatedAt: new Date(), ...extra } },
    { returnDocument: 'after', projection: APPOINTMENT_PROJECTION[req.user.role] }
  );
  if (!r) throw notFound(`No appointment in status [${from.join(', ')}] found`);
  await audit({ userId: req.user._id, action, collection: 'appointments', documentId: r._id });
  return decryptVisitNotes(r);
}

// PATCH /api/appointments/:id/check-in   (receptionist)
router.patch('/:id/check-in', authorize('receptionist'), validate('params', schemas.idParam),
  async (req, res) => res.json(await changeStatus(req, ['booked'], 'checked-in', 'CHECK_IN')));

// PATCH /api/appointments/:id/no-show   (receptionist, doctor own)
router.patch('/:id/no-show', authorize('receptionist', 'doctor'), validate('params', schemas.idParam),
  async (req, res) => res.json(await changeStatus(req, ['booked'], 'no-show', 'NO_SHOW')));

// PATCH /api/appointments/:id/complete   (doctor own) - adds the visit notes
router.patch('/:id/complete', authorize('doctor'), validate('params', schemas.idParam),
  validate('body', schemas.complete), async (req, res) => {
    // The diagnosis is encrypted here, in the API, before it ever reaches MongoDB.
    const visitNotes = { diagnosis: await encryptDiagnosis(req.body.diagnosis), notes: req.body.notes || '' };
    res.json(await changeStatus(req, ['checked-in'], 'completed', 'COMPLETE', { visitNotes }));
  });

// POST /api/appointments/:id/prescriptions   (doctor own; appointment checked-in or completed)
router.post('/:id/prescriptions', authorize('doctor'), validate('params', schemas.idParam),
  validate('body', schemas.prescription), async (req, res) => {
    const appt = await getDb().collection('appointments').findOne(
      { _id: new ObjectId(req.valid.params.id), doctorId: req.user.doctorId, status: { $in: ['checked-in', 'completed'] } }
    );
    if (!appt) throw notFound('No checked-in or completed appointment of yours with this id');
    const doc = {
      appointmentId: appt._id, patientId: appt.patientId, doctorId: appt.doctorId,
      issuedAt: new Date(), medications: req.body.medications,
    };
    const { insertedId } = await getDb().collection('prescriptions').insertOne(doc);
    await audit({ userId: req.user._id, action: 'ISSUE_PRESCRIPTION', collection: 'prescriptions', documentId: insertedId, details: { appointmentId: appt._id } });
    res.status(201).json({ _id: insertedId, ...doc });
  });

module.exports = router;
