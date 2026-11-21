// Database-level least privilege: what the API's own MongoDB account can and cannot do.
require('dotenv').config({ quiet: true });
const { MongoClient, ObjectId } = require('mongodb');
const { reseed, check, summary, header, c } = require('./helpers');

async function attempt(fn) {
  try { await fn(); return 'allowed'; } catch (e) { return `${e.codeName || e.code}`; }
}

(async () => {
  reseed();
  console.log(c.bold('CareSlot - database account privileges'));
  const app = new MongoClient(process.env.MONGODB_URI); await app.connect();
  const db = app.db(process.env.DB_NAME || 'careslot');

  header('careslot_app  (used by the API - custom role careslotAppRole)');
  const cases = [
    ['find appointments', () => db.collection('appointments').findOne(), 'allowed'],
    ['update an appointment', () => db.collection('appointments').updateOne({}, { $set: { updatedAt: new Date() } }), 'allowed'],
    ['insert into audit_logs', () => db.collection('audit_logs').insertOne({ action: 'LOGIN', timestamp: new Date(), details: {} }), 'allowed'],
    ['deleteMany on appointments', () => db.collection('appointments').deleteMany({}), 'Unauthorized'],
    ['drop the patients collection', () => db.collection('patients').drop(), 'Unauthorized'],
    ['update (tamper with) audit_logs', () => db.collection('audit_logs').updateMany({}, { $set: { action: 'LOGIN' } }), 'Unauthorized'],
    ['delete audit_logs', () => db.collection('audit_logs').deleteMany({}), 'Unauthorized'],
    ['create an index', () => db.collection('slots').createIndex({ end: 1 }), 'Unauthorized'],
    ['create a new database user', () => db.command({ createUser: 'evil', pwd: 'x', roles: ['root'] }), 'Unauthorized'],
    ['dropDatabase', () => db.dropDatabase(), 'Unauthorized'],
  ];
  for (const [label, fn, expect] of cases) {
    const got = await attempt(fn);
    check(`${label.padEnd(34)} -> ${got}`, got === expect);
  }
  const invalid = await attempt(() => db.collection('slots').insertOne({ doctorId: new ObjectId(), start: new Date(), end: new Date(Date.now() - 1), status: 'available', version: 0 }));
  check(`${'insert slot ending before it starts'.padEnd(34)} -> ${invalid === '121' ? '121 DocumentValidationFailure' : invalid}`, invalid === '121');
  await app.close();

  header('careslot_backup  (built-in backup role)');
  const bk = new MongoClient(process.env.BACKUP_URI); await bk.connect();
  const bdb = bk.db(process.env.DB_NAME || 'careslot');
  const rd = await attempt(() => bdb.collection('patients').findOne());
  check(`${'read for mongodump'.padEnd(34)} -> ${rd}`, rd === 'allowed');
  const w = await attempt(() => bdb.collection('patients').deleteMany({}));
  check(`${'delete patients'.padEnd(34)} -> ${w}`, w === 'Unauthorized');
  await bk.close();

  header('No credentials');
  const anon = new MongoClient(process.env.MONGODB_URI.replace(/\/\/[^@]+@/, '//'), { serverSelectionTimeoutMS: 3000 });
  const a = await attempt(async () => { await anon.connect(); await anon.db('careslot').collection('patients').findOne(); });
  check(`${'read patients without logging in'.padEnd(34)} -> ${a}`, a === 'Unauthorized');
  await anon.close();
  summary();
})().catch((e) => { console.error(e); process.exit(1); });
