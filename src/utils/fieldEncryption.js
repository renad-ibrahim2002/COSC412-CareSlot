// Client-Side Field Level Encryption (CSFLE) for the diagnosis field.
//
// MongoDB "explicit encryption": the API encrypts visitNotes.diagnosis BEFORE it
// is sent to the database and decrypts it AFTER it is read. The database, its
// administrators, and every backup file only ever see ciphertext
// (BSON Binary subtype 6). Explicit encryption works on MongoDB Community,
// Enterprise and Atlas.
//
//  - Master key (CMK): a 96-byte local key file that lives only on the API
//    server (CSFLE_MASTER_KEY_PATH). It is never stored in MongoDB.
//  - Data key (DEK): created once by db/setup-encryption.js, stored in the key
//    vault (encryption.__keyVault) and itself encrypted by the master key.
//  - Algorithm: AEAD_AES_256_CBC_HMAC_SHA_512-Random, so the same diagnosis
//    gives a different ciphertext every time (no frequency analysis). The
//    trade-off is that the field cannot be queried by value, which CareSlot
//    never needs to do.
const fs = require('fs');
const path = require('path');
const { ClientEncryption, Binary } = require('mongodb');

const KEY_VAULT_DB = 'encryption';
const KEY_VAULT_COLL = '__keyVault';
const KEY_VAULT_NAMESPACE = `${KEY_VAULT_DB}.${KEY_VAULT_COLL}`;
const DATA_KEY_NAME = 'careslot-diagnosis-key';
const ALGORITHM = 'AEAD_AES_256_CBC_HMAC_SHA_512-Random';

function masterKeyPath() {
  return path.resolve(process.env.CSFLE_MASTER_KEY_PATH || './keys/master-key.txt');
}

// Reads the 96-byte local master key (stored base64-encoded).
function loadMasterKey() {
  const file = masterKeyPath();
  if (!fs.existsSync(file)) {
    throw new Error(`Encryption master key not found at ${file}. Run "npm run setup:encryption" first.`);
  }
  const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  if (key.length !== 96) throw new Error(`Master key at ${file} must be 96 bytes (base64), found ${key.length}`);
  return key;
}

function kmsProviders(masterKey = loadMasterKey()) {
  return { local: { key: masterKey } };
}

let clientEncryption;

// Called once at start-up with the shared MongoClient.
function init(client, masterKey) {
  clientEncryption = new ClientEncryption(client, {
    keyVaultNamespace: KEY_VAULT_NAMESPACE,
    kmsProviders: kmsProviders(masterKey),
  });
  return clientEncryption;
}

function ce() {
  if (!clientEncryption) throw new Error('Field encryption not initialised - call init() first');
  return clientEncryption;
}

// Checks at start-up that the data key exists, so a missing key fails fast
// instead of on the first doctor visit.
async function assertDataKeyExists() {
  const key = await ce().getKeyByAltName(DATA_KEY_NAME);
  if (!key) throw new Error(`Data key "${DATA_KEY_NAME}" not found in ${KEY_VAULT_NAMESPACE}. Run "npm run setup:encryption".`);
}

async function encryptDiagnosis(plaintext) {
  return ce().encrypt(plaintext, { keyAltName: DATA_KEY_NAME, algorithm: ALGORITHM });
}

const isCiphertext = (v) => v instanceof Binary && v.sub_type === 6;

// Decrypts visitNotes.diagnosis in one appointment or an array of them.
// Documents without visitNotes (e.g. for admins/receptionists, whose
// projection removes the field) are returned unchanged.
async function decryptVisitNotes(docs) {
  const list = Array.isArray(docs) ? docs : [docs];
  for (const d of list) {
    if (d && d.visitNotes && isCiphertext(d.visitNotes.diagnosis)) {
      d.visitNotes.diagnosis = await ce().decrypt(d.visitNotes.diagnosis);
    }
  }
  return docs;
}

module.exports = {
  init, assertDataKeyExists, encryptDiagnosis, decryptVisitNotes, isCiphertext, loadMasterKey, kmsProviders,
  masterKeyPath, KEY_VAULT_DB, KEY_VAULT_COLL, KEY_VAULT_NAMESPACE, DATA_KEY_NAME, ALGORITHM,
};
