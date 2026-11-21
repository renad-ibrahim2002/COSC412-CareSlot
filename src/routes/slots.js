const express = require('express');
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { validate, schemas } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { conflict, notFound } = require('../utils/httpError');

const router = express.Router();
router.use(authenticate);

// PATCH /api/slots/:id/status   { status: "blocked" | "available", version }
// Doctor (own slots only) or admin. OPTIMISTIC LOCKING: the update only matches
// if the slot still has the version the client read. If someone else changed
// the slot in between (e.g. a receptionist booked it), version has moved on,
// nothing is modified and the client gets 409 "refresh and try again".
router.patch('/:id/status', authorize('doctor', 'admin'), validate('params', schemas.idParam),
  validate('body', schemas.slotStatus), async (req, res) => {
    const { status, version } = req.body;
    const filter = {
      _id: new ObjectId(req.valid.params.id),
      version,
      status: { $in: ['available', 'blocked'] }, // a booked slot must be cancelled first
    };
    if (req.user.role === 'doctor') filter.doctorId = req.user.doctorId; // ownership

    const r = await getDb().collection('slots').findOneAndUpdate(
      filter, { $set: { status }, $inc: { version: 1 } }, { returnDocument: 'after' }
    );
    if (!r) {
      const current = await getDb().collection('slots').findOne(
        { _id: new ObjectId(req.valid.params.id), ...(req.user.role === 'doctor' ? { doctorId: req.user.doctorId } : {}) },
        { projection: { status: 1, version: 1 } }
      );
      if (!current) throw notFound('Slot not found');
      throw conflict('Slot was changed by someone else. Refresh and try again.', { current });
    }
    await audit({ userId: req.user._id, action: status === 'blocked' ? 'BLOCK_SLOT' : 'UNBLOCK_SLOT', collection: 'slots', documentId: r._id, details: { version: r.version } });
    res.json(r);
  });

module.exports = router;
