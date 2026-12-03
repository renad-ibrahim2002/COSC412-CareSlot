// Sets up Client-Side Field Level Encryption for the diagnosis field (run once, as the admin).
//
//  1. Creates the 96-byte local master key file (keys/master-key.txt) if it does not exist.
//     This file is the most sensitive secret in CareSlot: it is git-ignored, it is never
//     stored in MongoDB, and it must be backed up separately from the database backups.
//  2. Creates the key vault collection encryption.__keyVault with the unique partial
//     index on keyAltNames that MongoDB requires.
//  3. Creates the data key "careslot-diagnosis-key" (itself encrypted by the master key)
//     if it does not exist yet. Re-running the script never replaces an existing key,
//     because that would make every stored diagnosis unreadable.
//
// Usage:  npm run setup:encryption      (also called automatically by db/seed.js)
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MongoClient, ClientEncryption } = require('mongodb');
const fe = require('../src/utils/fieldEncryption');

function ensureMasterKeyFile() {
  const file = fe.masterKeyPath();
  if (fs.existsSync(file)) return { file, created: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, crypto.randomBytes(96).toString('base64') + '\n', { mode: 0o600 });
  return { file, created: true };
}

async function ensureEncryption(client, log = console.log) {
  const { file, created } = ensureMasterKeyFile();
  log(`${created ? 'created' : 'found'} master key ${file}`);

  const vault = client.db(fe.KEY_VAULT_DB).collection(fe.KEY_VAULT_COLL);
  await vault.createIndex(
    { keyAltNames: 1 },
    { unique: true, partialFilterExpression: { keyAltNames: { $exists: true } }, name: 'uniq_keyAltNames' }
  );

  const ce = new ClientEncryption(client, { keyVaultNamespace: fe.KEY_VAULT_NAMESPACE, kmsProviders: fe.kmsProviders() });
  const existing = await ce.getKeyByAltName(fe.DATA_KEY_NAME);
  if (existing) {
    log(`found data key "${fe.DATA_KEY_NAME}" in ${fe.KEY_VAULT_NAMESPACE}`);
  } else {
    await ce.createDataKey('local', { keyAltNames: [fe.DATA_KEY_NAME] });
    log(`created data key "${fe.DATA_KEY_NAME}" in ${fe.KEY_VAULT_NAMESPACE}`);
  }
  return ce;
}

module.exports = { ensureEncryption };

if (require.main === module) {
  (async () => {
    const client = new MongoClient(process.env.MONGODB_ADMIN_URI);
    await client.connect();
    try { await ensureEncryption(client); } finally { await client.close(); }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
