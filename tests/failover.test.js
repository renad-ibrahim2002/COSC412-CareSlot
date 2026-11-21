// Replica-set failover: the primary steps down while patients keep booking.
const { api, login, reseed, adminDb, check, summary, header, c } = require('./helpers');

const primaryName = () => adminDb(async (_db, client) =>
  (await client.db('admin').command({ replSetGetStatus: 1 })).members.find((m) => m.stateStr === 'PRIMARY')?.name);

(async () => {
  reseed();
  console.log(c.bold('CareSlot - replica set failover test'));
  const reception = await login('fatema.receptionist@careslot.bh');
  const { slots, patients } = await adminDb(async (db) => ({
    slots: await db.collection('slots').find({ status: 'available', start: { $gt: new Date() } }).limit(10).toArray(),
    patients: (await db.collection('patients').find().toArray()).map((p) => String(p._id)),
  }));
  header('Booking 10 appointments; the primary is forced to step down after the 3rd');
  const before = await primaryName();
  console.log(`  primary before: ${before}`);
  const results = [];
  for (let i = 0; i < slots.length; i++) {
    if (i === 3) {
      await adminDb((_db, client) => client.db('admin').command({ replSetStepDown: 30, secondaryCatchUpPeriodSecs: 5 })).catch(() => {});
      console.log(c.yellow('  >>> primary stepped down (simulated server failure)'));
    }
    const t = Date.now();
    const r = await api('POST', '/api/appointments', { token: reception, body: { slotId: String(slots[i]._id), patientId: patients[i], reason: 'Failover test' } });
    results.push(r.status);
    console.log(`  booking ${String(i + 1).padStart(2)} -> ${r.status === 201 ? c.green(r.status) : c.red(r.status)}  ${Date.now() - t} ms`);
  }
  const after = await primaryName();
  console.log(`  primary after:  ${after}`);
  check('A new primary was elected', before !== after);
  check('All 10 bookings succeeded across the failover (no lost or failed writes)', results.every((s) => s === 201));
  const n = await adminDb((db) => db.collection('appointments').countDocuments({ reason: 'Failover test' }));
  check('All 10 appointments are stored (majority write concern)', n === 10, `${n} found`);
  summary();
})().catch((e) => { console.error(e); process.exit(1); });
