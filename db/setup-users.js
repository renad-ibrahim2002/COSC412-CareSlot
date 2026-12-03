// Creates the DATABASE-LEVEL access control for CareSlot (run once, as an admin).
//
//  careslotAppRole  (custom role, used by the API through the careslot_app user)
//    - find/insert/update on the data collections
//    - find/insert ONLY on audit_logs  -> the audit trail is append-only
//    - NO remove, drop, createIndex, or user-admin actions at all
//      -> even if the API were fully compromised, the attacker could not
//         delete medical records or wipe the database through this account.
//
//  keyVaultReader  (custom role in the "encryption" database, also given to careslot_app)
//    - find ONLY on encryption.__keyVault -> the API can use, but never change, encryption keys
//
//  careslot_backup  (built-in "backup" role only) - can read everything for
//    mongodump but cannot write, so a leaked backup password cannot destroy data.
//
// Restores are run by the clinic administrator account (rare, manual action).
require('dotenv').config({ quiet: true });
const { MongoClient } = require('mongodb');

const DB = process.env.DB_NAME || 'careslot';
const DATA = ['users', 'patients', 'doctors', 'slots', 'appointments', 'prescriptions'];

async function upsertRole(db, role, privileges) {
  const exists = (await db.command({ rolesInfo: role })).roles.length > 0;
  await db.command(exists
    ? { updateRole: role, privileges, roles: [] }
    : { createRole: role, privileges, roles: [] });
  console.log(`${exists ? 'updated' : 'created'} role ${role}`);
}

async function upsertUser(db, user, pwd, roles) {
  const exists = (await db.command({ usersInfo: user })).users.length > 0;
  await db.command(exists ? { updateUser: user, pwd, roles } : { createUser: user, pwd, roles });
  console.log(`${exists ? 'updated' : 'created'} user ${user} (${roles.map((r) => r.role).join(', ')})`);
}

(async () => {
  const client = new MongoClient(process.env.MONGODB_ADMIN_URI);
  await client.connect();
  const admin = client.db('admin');
  const app = client.db(DB);

  await upsertRole(app, 'careslotAppRole', [
    ...DATA.map((c) => ({ resource: { db: DB, collection: c }, actions: ['find', 'insert', 'update'] })),
    { resource: { db: DB, collection: 'audit_logs' }, actions: ['find', 'insert'] },
  ]);

  // Encryption key vault: read-only, so the API can use the data key but can never create,
  // replace or delete keys (only the admin can, through db/setup-encryption.js).
  // MongoDB only lets a role grant privileges on its own database, so this is a second
  // role defined in the "encryption" database.
  await upsertRole(client.db('encryption'), 'keyVaultReader', [
    { resource: { db: 'encryption', collection: '__keyVault' }, actions: ['find'] },
  ]);

  await upsertUser(app, 'careslot_app', process.env.APP_DB_PASSWORD, [{ role: 'careslotAppRole', db: DB }, { role: 'keyVaultReader', db: 'encryption' }]);
  await upsertUser(admin, 'careslot_backup', process.env.BACKUP_DB_PASSWORD, [{ role: 'backup', db: 'admin' }]);

  await client.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
