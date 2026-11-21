// Role-based access control.
// Layer 1 (here): which ROLES may call an endpoint.
// Layer 2 (in each route): ownership checks - e.g. a patient may only touch
// their own appointments, a doctor only their own patients.
// Layer 3 (field level): FIELD_VIEWS strips medical fields for roles that
// must not see them, using a MongoDB projection so the data never leaves the DB.
// Layer 4 (database): the API connects as careslot_app, which has no
// remove/drop privileges at all (see db/setup-users.js).
const { forbidden } = require('../utils/httpError');
const { audit } = require('../utils/audit');

const ROLES = Object.freeze(['admin', 'doctor', 'receptionist', 'patient']);

function authorize(...allowed) {
  return async (req, _res, next) => {
    if (!req.user || !allowed.includes(req.user.role)) {
      await audit({
        userId: req.user?._id,
        action: 'ACCESS_DENIED',
        collection: null,
        documentId: null,
        details: { method: req.method, path: req.originalUrl, role: req.user?.role },
      }).catch(() => {});
      return next(forbidden());
    }
    next();
  };
}

// Projection applied to appointment reads, per role.
const APPOINTMENT_PROJECTION = {
  admin: { visitNotes: 0 },        // manages the clinic, not clinical content
  receptionist: { visitNotes: 0 }, // bookings only - never diagnoses
  doctor: {},                      // full record (ownership checked separately)
  patient: {},                     // own record only (ownership checked separately)
};

module.exports = { authorize, ROLES, APPOINTMENT_PROJECTION };
