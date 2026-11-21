const express = require('express');
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { validate, schemas } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notFound } = require('../utils/httpError');

const router = express.Router();
router.use(authenticate);

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PUBLIC_FIELDS = { name: 1, specialty: 1, bio: 1, workingHours: 1, slotLength: 1 };

// GET /api/doctors?q=derm&specialty=Dermatology   (all roles)
router.get('/', validate('query', schemas.doctorSearch), async (req, res) => {
  const { q, specialty } = req.valid.query;
  const filter = {};
  if (q) filter.$text = { $search: q };                                     // text index
  if (specialty) filter.specialty = new RegExp(`^${escapeRegex(specialty)}$`, 'i'); // escaped - no ReDoS/injection
  const doctors = await getDb().collection('doctors')
    .find(filter, { projection: q ? { ...PUBLIC_FIELDS, score: { $meta: 'textScore' } } : PUBLIC_FIELDS })
    .sort(q ? { score: { $meta: 'textScore' } } : { name: 1 })
    .limit(50).toArray();
  res.json(doctors);
});

// GET /api/doctors/:id/slots?date=2026-11-22   (all roles) - free slots on a day
router.get('/:id/slots', validate('params', schemas.idParam), validate('query', schemas.slotQuery), async (req, res) => {
  const day = new Date(req.valid.query.date);
  const from = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
  const to = new Date(from.getTime() + 24 * 3600 * 1000);
  // Uses index { doctorId: 1, status: 1, start: 1 } - equality, equality, range (ESR).
  const slots = await getDb().collection('slots')
    .find({ doctorId: new ObjectId(req.valid.params.id), status: 'available', start: { $gte: from, $lt: to } },
      { projection: { start: 1, end: 1, version: 1 } })
    .sort({ start: 1 }).toArray();
  res.json(slots);
});

// PUT /api/doctors/:id/working-hours   (admin)
router.put('/:id/working-hours', authorize('admin'), validate('params', schemas.idParam),
  validate('body', schemas.workingHours), async (req, res) => {
    const r = await getDb().collection('doctors').findOneAndUpdate(
      { _id: new ObjectId(req.valid.params.id) },
      { $set: { workingHours: req.body.workingHours, slotLength: req.body.slotLength } },
      { returnDocument: 'after', projection: PUBLIC_FIELDS }
    );
    if (!r) throw notFound('Doctor not found');
    await audit({ userId: req.user._id, action: 'UPDATE_DOCTOR', collection: 'doctors', documentId: r._id, details: req.body });
    res.json(r);
  });

// POST /api/doctors/:id/slots/generate   (admin) - creates the next 14 days of slots
// from the doctor's working hours. Re-running it is safe: the unique index
// { doctorId, start } rejects duplicates and ordered:false skips them.
router.post('/:id/slots/generate', authorize('admin'), validate('params', schemas.idParam), async (req, res) => {
  const doctor = await getDb().collection('doctors').findOne({ _id: new ObjectId(req.valid.params.id) });
  if (!doctor) throw notFound('Doctor not found');
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const slots = [];
  const today = new Date();
  for (let d = 1; d <= 14; d++) {
    const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + d));
    for (const wh of doctor.workingHours.filter((w) => w.day === DAYS[date.getUTCDay()])) {
      const [sh, sm] = wh.start.split(':').map(Number);
      const [eh, em] = wh.end.split(':').map(Number);
      for (let m = sh * 60 + sm; m + doctor.slotLength <= eh * 60 + em; m += doctor.slotLength) {
        const start = new Date(date.getTime() + m * 60000);
        slots.push({ doctorId: doctor._id, start, end: new Date(start.getTime() + doctor.slotLength * 60000), status: 'available', version: 0 });
      }
    }
  }
  let inserted = 0;
  try {
    if (slots.length) inserted = (await getDb().collection('slots').insertMany(slots, { ordered: false })).insertedCount;
  } catch (err) {
    if (err.code !== 11000) throw err;
    inserted = err.result?.insertedCount ?? 0; // duplicates skipped
  }
  await audit({ userId: req.user._id, action: 'GENERATE_SLOTS', collection: 'slots', documentId: doctor._id, details: { inserted } });
  res.status(201).json({ generated: inserted, skippedExisting: slots.length - inserted });
});

module.exports = router;
