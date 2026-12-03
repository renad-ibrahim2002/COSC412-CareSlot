// Client-Side Field Level Encryption of the diagnosis field.
// Shows that the API encrypts the diagnosis before MongoDB sees it, that only
// authorised users get it back in plaintext, and that the database itself
// refuses plaintext diagnoses.
require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const { MongoClient, ObjectId, Binary, BSON } = require('mongodb');
const { api, login, reseed, adminDb, check, summary, header, line, c } = require('./helpers');
const fe = require('../src/utils/fieldEncryption');

const DIAGNOSIS = 'Allergic contact dermatitis';

async function attempt(fn) {
  try { await fn(); return 'allowed'; } catch (e) { return `${e.codeName || e.code}`; }
}

(async () => {
  reseed();
  console.log(c.bold('CareSlot - client-side field level encryption (diagnosis)'));
  const sara = await login('sara.al.hashimi@careslot.bh');
  const reception = await login('fatema.receptionist@careslot.bh');
  const drNoor = await login('dr.noor.abdulla@careslot.bh');
  const admin = await login('clinic.admin@careslot.bh');

  // Book -> check in -> complete, so a NEW diagnosis is written through the API
  let r = await api('GET', '/api/doctors?q=Noor', { token: sara });
  const noor = r.data.find((d) => d.name === 'Dr. Noor Abdulla');
  const date = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  r = await api('GET', `/api/doctors/${noor._id}/slots?date=${date}`, { token: sara });
  r = await api('POST', '/api/appointments', { token: sara, body: { slotId: r.data[0]._id, reason: 'Rash on both hands' } });
  const apptId = r.data._id;
  await api('PATCH', `/api/appointments/${apptId}/check-in`, { token: reception });

  header('Test 1 - the API encrypts before writing, and decrypts for the doctor');
  r = await api('PATCH', `/api/appointments/${apptId}/complete`, { token: drNoor, body: { diagnosis: DIAGNOSIS, notes: 'Patch test advised.' } });
  line('PATCH', '/api/appointments/:id/complete', r.status, `doctor sees diagnosis="${r.data.visitNotes?.diagnosis}"`);
  check('doctor gets the plaintext diagnosis back', r.status === 200 && r.data.visitNotes.diagnosis === DIAGNOSIS);

  header('Test 2 - what is actually stored in MongoDB (read as the database admin)');
  const raw = await adminDb((db) => db.collection('appointments').findOne({ _id: new ObjectId(apptId) }));
  const stored = raw.visitNotes.diagnosis;
  const bytes = Buffer.from(BSON.serialize(raw));
  console.log(`  stored diagnosis: ${c.dim(`Binary(subtype ${stored.sub_type}, ${stored.buffer.length} bytes) ${Buffer.from(stored.buffer).toString('base64').slice(0, 40)}...`)}`);
  check('diagnosis is stored as CSFLE ciphertext (BSON Binary subtype 6)', stored instanceof Binary && stored.sub_type === 6);
  check('the plaintext diagnosis appears nowhere in the stored document', !bytes.includes(Buffer.from(DIAGNOSIS)));
  check('the free-text notes field is unchanged (only the diagnosis is encrypted)', raw.visitNotes.notes === 'Patch test advised.');
  const seeded = await adminDb((db) => db.collection('appointments').find({ status: 'completed' }).toArray());
  const allEncrypted = seeded.every((a) => a.visitNotes.diagnosis instanceof Binary && a.visitNotes.diagnosis.sub_type === 6);
  check(`all ${seeded.length} completed appointments hold an encrypted diagnosis`, allEncrypted);

  header('Test 3 - who gets the plaintext through the API');
  r = await api('GET', `/api/appointments/${apptId}`, { token: sara });
  line('GET', '/api/appointments/:id', r.status, `patient (own record): diagnosis="${r.data.visitNotes?.diagnosis}"`);
  check('patient sees their own diagnosis, decrypted', r.status === 200 && r.data.visitNotes.diagnosis === DIAGNOSIS);
  for (const [role, token] of [['receptionist', reception], ['admin', admin]]) {
    r = await api('GET', `/api/appointments/${apptId}`, { token });
    line('GET', '/api/appointments/:id', r.status, `${role}: visitNotes ${r.data && 'visitNotes' in r.data ? 'INCLUDED' : 'removed by projection'}`);
    check(`${role} never receives the diagnosis`, r.status === 200 && !('visitNotes' in r.data));
  }

  header('Test 4 - the database rejects a plaintext diagnosis');
  const ins = await adminDb((db) => attempt(() => db.collection('appointments').insertOne({
    ...raw, _id: new ObjectId(), status: 'completed', start: new Date(raw.start.getTime() + 3600000),
    visitNotes: { diagnosis: 'Plaintext diagnosis', notes: '' },
  })));
  console.log(`  direct insert with diagnosis as a string -> ${ins}${ins === '121' ? ' (DocumentValidationFailure)' : ''}`);
  check('$jsonSchema validator rejects an unencrypted diagnosis (121 DocumentValidationFailure)', ins === 'DocumentValidationFailure' || ins === '121');

  header('Test 5 - keys: the API account and a stolen database cannot decrypt on their own');
  const app = new MongoClient(process.env.MONGODB_URI); await app.connect();
  const vault = app.db(fe.KEY_VAULT_DB).collection(fe.KEY_VAULT_COLL);
  const read = await attempt(() => vault.findOne({ keyAltNames: fe.DATA_KEY_NAME }));
  const write = await attempt(() => vault.insertOne({ keyAltNames: ['attacker-key'] }));
  const del = await attempt(() => vault.deleteMany({}));
  await app.close();
  console.log(`  careslot_app on encryption.__keyVault: find=${read}, insert=${write}, delete=${del}`);
  check('API account can read the key vault (needed to decrypt)', read === 'allowed');
  check('API account cannot add or delete encryption keys', write === 'Unauthorized' && del === 'Unauthorized');
  const keyDoc = await adminDb((_db, client) => client.db(fe.KEY_VAULT_DB).collection(fe.KEY_VAULT_COLL).findOne({ keyAltNames: fe.DATA_KEY_NAME }));
  check('the data key in MongoDB is itself encrypted by the master key (masterKey.provider = local)', keyDoc && keyDoc.masterKey.provider === 'local' && keyDoc.keyMaterial instanceof Binary);
  // Someone with a full copy of the database (or a backup file) but WITHOUT the master key file:
  const thief = await adminDb(async (_db, client) => {
    fe.init(client, crypto.randomBytes(96)); // wrong master key
    try { await fe.decryptVisitNotes({ visitNotes: { diagnosis: stored } }); return 'decrypted'; } catch (e) { return e.message; }
  });
  console.log(`  decrypting with the database but a different master key -> ${c.red(thief)}`);
  check('the ciphertext cannot be decrypted without the master key file', thief !== 'decrypted');

  summary();
})().catch((e) => { console.error(e); process.exit(1); });
