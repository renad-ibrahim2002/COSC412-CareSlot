// Prints document counts (and index/validator status) - used by the recovery demo.
require('dotenv').config({ quiet: true });
const { MongoClient } = require('mongodb');
(async () => {
  const client = new MongoClient(process.env.MONGODB_ADMIN_URI);
  await client.connect();
  const db = client.db(process.env.DB_NAME || 'careslot');
  const names = ['users', 'patients', 'doctors', 'slots', 'appointments', 'prescriptions', 'audit_logs'];
  const row = [];
  for (const n of names) row.push(`${n}=${await db.collection(n).countDocuments()}`);
  console.log('  ' + row.join('  '));
  if (process.argv[2] === '--details') {
    const info = await db.listCollections({ name: 'appointments' }).next();
    const idx = info ? (await db.collection('appointments').indexes()).map((i) => i.name) : [];
    console.log(`  appointments validator: ${info?.options?.validator ? 'present' : 'MISSING'}; indexes: ${idx.join(', ') || 'none'}`);
  }
  await client.close();
})();
