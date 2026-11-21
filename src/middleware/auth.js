// Authentication: verifies the JWT and loads the current user.
// The user is re-read from the database on every request so that a
// deactivated account loses access immediately, even if its token has not expired.
const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { unauthorized } = require('../utils/httpError');

async function authenticate(req, _res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(unauthorized());

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return next(unauthorized('Invalid or expired token'));
  }

  if (!ObjectId.isValid(String(payload.sub))) return next(unauthorized('Invalid token'));
  const user = await getDb().collection('users').findOne(
    { _id: new ObjectId(String(payload.sub)), isActive: true },
    { projection: { passwordHash: 0 } }
  );
  if (!user) return next(unauthorized('Account not found or deactivated'));

  req.user = user;

  // Resolve the role-specific profile id once, so routes can check ownership.
  if (user.role === 'patient') {
    const p = await getDb().collection('patients').findOne({ userId: user._id }, { projection: { _id: 1 } });
    req.user.patientId = p?._id;
  } else if (user.role === 'doctor') {
    const d = await getDb().collection('doctors').findOne({ userId: user._id }, { projection: { _id: 1 } });
    req.user.doctorId = d?._id;
  }
  next();
}

module.exports = { authenticate };
