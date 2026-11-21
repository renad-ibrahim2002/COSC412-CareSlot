// Staff account management - admin only.
const express = require('express');
const bcrypt = require('bcryptjs');
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { validate, schemas } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notFound, conflict, badRequest } = require('../utils/httpError');

const router = express.Router();
router.use(authenticate, authorize('admin'));

// GET /api/users
router.get('/', async (_req, res) => {
  const users = await getDb().collection('users')
    .find({}, { projection: { passwordHash: 0 } }).sort({ role: 1, name: 1 }).toArray();
  res.json(users);
});

// POST /api/users  - create receptionist/admin accounts
router.post('/', validate('body', schemas.createStaff), async (req, res) => {
  const { password, ...rest } = req.body;
  const doc = { ...rest, passwordHash: await bcrypt.hash(password, 12), isActive: true, createdAt: new Date() };
  try {
    const { insertedId } = await getDb().collection('users').insertOne(doc);
    await audit({ userId: req.user._id, action: 'CREATE_USER', collection: 'users', documentId: insertedId, details: { role: doc.role } });
    res.status(201).json({ _id: insertedId, name: doc.name, email: doc.email, role: doc.role });
  } catch (err) {
    if (err.code === 11000) throw conflict('An account with this email already exists');
    throw err;
  }
});

// PATCH /api/users/:id/deactivate  - soft delete (accounts are never removed)
router.patch('/:id/deactivate', validate('params', schemas.idParam), async (req, res) => {
  if (req.valid.params.id === String(req.user._id)) throw badRequest('You cannot deactivate your own account');
  const r = await getDb().collection('users').findOneAndUpdate(
    { _id: new ObjectId(req.valid.params.id), isActive: true },
    { $set: { isActive: false, deactivatedAt: new Date() } },
    { returnDocument: 'after', projection: { passwordHash: 0 } }
  );
  if (!r) throw notFound('Active user not found');
  await audit({ userId: req.user._id, action: 'DEACTIVATE_USER', collection: 'users', documentId: r._id });
  res.json(r);
});

module.exports = router;
