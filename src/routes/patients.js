const express = require('express');
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { validate, schemas, Joi } = require('../middleware/validate');
const { forbidden, notFound } = require('../utils/httpError');
const { ACTIVE } = require('../services/booking');

const router = express.Router();
router.use(authenticate);

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/patients?q=sara   (receptionist, admin) - CONTACT DETAILS ONLY.
// The pipeline never selects medical fields, so they cannot leak.
router.get('/', authorize('receptionist', 'admin'),
  validate('query', Joi.object({ q: Joi.string().trim().min(2).max(60) })), async (req, res) => {
    const q = req.valid.query.q;
    const rows = await getDb().collection('patients').aggregate([
      { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'u' } },
      { $unwind: '$u' },
      ...(q ? [{ $match: { 'u.name': new RegExp(escapeRegex(q), 'i') } }] : []),
      { $project: { _id: 1, name: '$u.name', email: '$u.email', phone: '$u.phone', isActive: '$u.isActive' } },
      { $sort: { name: 1 } }, { $limit: 50 },
    ]).toArray();
    res.json(rows);
  });

// GET /api/patients/:id/medical   (doctor with an appointment with this patient, or the patient themself)
router.get('/:id/medical', authorize('doctor', 'patient'), validate('params', schemas.idParam), async (req, res) => {
  const patientId = new ObjectId(req.valid.params.id);
  if (req.user.role === 'patient' && String(req.user.patientId) !== String(patientId)) throw forbidden();
  if (req.user.role === 'doctor') {
    const treats = await getDb().collection('appointments').findOne(
      { patientId, doctorId: req.user.doctorId, status: { $in: [...ACTIVE, 'completed'] } }, { projection: { _id: 1 } }
    );
    if (!treats) throw forbidden('You can only view the records of your own patients');
  }
  const profile = await getDb().collection('patients').findOne({ _id: patientId });
  if (!profile) throw notFound('Patient not found');
  res.json(profile);
});

module.exports = router;
