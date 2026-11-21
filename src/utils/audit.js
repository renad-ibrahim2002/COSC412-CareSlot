// Append-only audit trail. The careslot_app DB user can only insert/find on
// audit_logs (no update/remove), so the API itself cannot rewrite history.
const { getDb } = require('../db');

async function audit({ userId, action, collection, documentId, details = {}, session }) {
  await getDb().collection('audit_logs').insertOne(
    { userId, action, collection, documentId, timestamp: new Date(), details },
    session ? { session } : undefined
  );
}

module.exports = { audit };
