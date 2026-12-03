// MongoDB connection (single shared client for the whole API).
const { MongoClient } = require('mongodb');
const fieldEncryption = require('./utils/fieldEncryption');

let client;
let db;

async function connect() {
  if (db) return db;
  client = new MongoClient(process.env.MONGODB_URI, {
    // Durable writes: acknowledged by a majority of replica-set members,
    // so an acknowledged booking survives a primary failover.
    writeConcern: { w: 'majority', wtimeoutMS: 5000 },
    readConcern: { level: 'majority' },
    retryWrites: true,
    retryReads: true,
    maxPoolSize: 50,
    serverSelectionTimeoutMS: 5000,
    appName: 'careslot-api',
  });
  await client.connect();
  db = client.db(process.env.DB_NAME || 'careslot');
  await db.command({ ping: 1 });
  // Client-Side Field Level Encryption for visitNotes.diagnosis (fails fast if the key is missing)
  fieldEncryption.init(client);
  await fieldEncryption.assertDataKeyExists();
  return db;
}

function getDb() {
  if (!db) throw new Error('Database not connected - call connect() first');
  return db;
}

function getClient() {
  if (!client) throw new Error('Database not connected - call connect() first');
  return client;
}

async function close() {
  if (client) await client.close();
  client = undefined;
  db = undefined;
}

module.exports = { connect, getDb, getClient, close };
