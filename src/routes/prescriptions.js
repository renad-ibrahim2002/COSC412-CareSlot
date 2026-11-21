// Prescriptions are read-only through the API once issued (no update/delete
// endpoints exist, and the DB user has no remove privilege).
const express = require('express');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');

const router = express.Router();
router.use(authenticate);

// GET /api/prescriptions   patient: own prescriptions; doctor: ones they wrote.
// Receptionists and admins have no access to prescriptions at all.
router.get('/', authorize('patient', 'doctor'), async (req, res) => {
  const filter = req.user.role === 'patient' ? { patientId: req.user.patientId } : { doctorId: req.user.doctorId };
  const rows = await getDb().collection('prescriptions').find(filter).sort({ issuedAt: -1 }).limit(100).toArray();
  res.json(rows);
});

module.exports = router;
