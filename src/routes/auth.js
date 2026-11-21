const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { getDb } = require('../db');
const { validate, schemas } = require('../middleware/validate');
const { authenticate } = require('../middleware/auth');
const { runTransaction } = require('../utils/transaction');
const { audit } = require('../utils/audit');
const { unauthorized, conflict } = require('../utils/httpError');

const router = express.Router();
const BCRYPT_ROUNDS = 12;
// Compared against when the email does not exist, so a missing account takes
// the same time as a wrong password (prevents user enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

// 5 failed attempts per email+IP every 15 minutes, then HTTP 429.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.email || '').toLowerCase()}`,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many failed login attempts. Try again in 15 minutes.' },
});

// POST /api/auth/login
router.post('/login', validate('body', schemas.login), loginLimiter, async (req, res) => {
  const { email, password } = req.body;
  const user = await getDb().collection('users').findOne({ email });
  const ok = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);

  if (!user || !ok || !user.isActive) {
    await audit({ userId: user?._id ?? null, action: 'LOGIN_FAILED', collection: 'users', documentId: user?._id ?? null, details: { email, ip: req.ip } });
    throw unauthorized('Invalid email or password'); // same message either way
  }

  const token = jwt.sign({ sub: String(user._id), role: user.role }, process.env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: process.env.JWT_EXPIRES_IN || '1h',
  });
  await audit({ userId: user._id, action: 'LOGIN', collection: 'users', documentId: user._id, details: { ip: req.ip } });
  res.json({ token, user: { _id: user._id, name: user.name, role: user.role } });
});

// POST /api/auth/register  - public self-registration, always creates a PATIENT.
// The role is never taken from the request, so nobody can register as admin.
router.post('/register', validate('body', schemas.registerPatient), async (req, res) => {
  const { name, email, phone, password, dateOfBirth, gender } = req.body;
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const db = getDb();

  try {
    const result = await runTransaction(async (session) => {
      const now = new Date();
      const { insertedId: userId } = await db.collection('users').insertOne(
        { name, email, phone, passwordHash, role: 'patient', isActive: true, createdAt: now }, { session }
      );
      const { insertedId: patientId } = await db.collection('patients').insertOne(
        { userId, dateOfBirth: new Date(dateOfBirth), gender, allergies: [], chronicConditions: [] }, { session }
      );
      await audit({ userId, action: 'REGISTER', collection: 'users', documentId: userId, details: { patientId }, session });
      return { userId, patientId };
    });
    res.status(201).json({ message: 'Account created', ...result });
  } catch (err) {
    if (err.code === 11000) throw conflict('An account with this email already exists');
    throw err;
  }
});

// GET /api/auth/me
router.get('/me', authenticate, (req, res) => res.json(req.user));

module.exports = router;
