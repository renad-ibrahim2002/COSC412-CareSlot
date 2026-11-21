// Concurrency and transaction-safety tests.
const { ObjectId } = require('mongodb');
const { api, login, reseed, adminDb, check, summary, header, c } = require('./helpers');
const { MongoClient } = require('mongodb');

const PATIENT_EMAILS = ['sara.al.hashimi', 'ali.jawad', 'huda.isa', 'mohammed.saleh', 'aisha.rashid', 'hassan.ebrahim', 'reem.al.qassab',
  'jassim.al.doseri', 'mariam.taher', 'abdulla.kooheji', 'dana.al.zayani', 'salman.hubail'].map((e) => `${e}@careslot.bh`);

const txnStats = () => adminDb(async (_db, client) => (await client.db('admin').command({ serverStatus: 1 })).transactions);
const tally = (results) => results.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {});

(async () => {
  reseed();
  console.log(c.bold('CareSlot API - concurrency & transaction tests'));
  const patients = await Promise.all(PATIENT_EMAILS.map((e) => login(e)));
  const reception = [await login('fatema.receptionist@careslot.bh'), await login('ameena.receptionist@careslot.bh')];
  // Dr. Fatima's free slot is kept aside for the optimistic-locking test.
  const { freeSlots, patientIds, fSlot } = await adminDb(async (db) => {
    const fatimaDoc = await db.collection('doctors').findOne({ name: 'Dr. Fatima Al-Khalifa' });
    const fSlot = await db.collection('slots').findOne({ doctorId: fatimaDoc._id, status: 'available', start: { $gt: new Date() } });
    return {
      fSlot,
      freeSlots: await db.collection('slots').find({ status: 'available', start: { $gt: new Date() }, _id: { $ne: fSlot._id } }).sort({ doctorId: 1, start: 1 }).toArray(),
      patientIds: (await db.collection('patients').find().toArray()).map((p) => String(p._id)),
    };
  });

  // ---------------------------------------------------------------- Test 1
  header('Test 1 - 20 simultaneous requests for the SAME slot');
  const target = freeSlots[0];
  const before = await txnStats();
  const requests = [
    ...patients.map((t) => ({ token: t, body: { slotId: String(target._id), reason: 'Race test' } })),
    ...Array.from({ length: 8 }, (_, i) => ({ token: reception[i % 2], body: { slotId: String(target._id), patientId: patientIds[i], reason: 'Race test (front desk)' } })),
  ];
  const t0 = Date.now();
  const results = await Promise.all(requests.map((r) => api('POST', '/api/appointments', r)));
  const ms = Date.now() - t0;
  const after = await txnStats();
  console.log(`  Sent ${requests.length} POST /api/appointments at once (12 patients + 8 front-desk) in ${ms} ms`);
  console.log(`  Responses: ${JSON.stringify(tally(results))}`);
  console.log(`  Server transactions: started +${after.totalStarted - before.totalStarted}, committed +${after.totalCommitted - before.totalCommitted}, aborted +${after.totalAborted - before.totalAborted} (write conflicts, then retried)`);
  const db1 = await adminDb(async (db) => ({
    active: await db.collection('appointments').countDocuments({ slotId: target._id, status: { $in: ['booked', 'checked-in'] } }),
    slot: await db.collection('slots').findOne({ _id: target._id }),
  }));
  check('Exactly one request succeeded (201)', results.filter((r) => r.status === 201).length === 1);
  check(`Other ${requests.length - 1} requests got 409 Conflict`, results.filter((r) => r.status === 409).length === requests.length - 1,
    `"${results.find((r) => r.status === 409)?.data.error}"`);
  check('Database holds exactly 1 active appointment', db1.active === 1, `slot.status=${db1.slot.status}, version=${db1.slot.version}`);

  // ---------------------------------------------------------------- Test 2
  header('Test 2 - burst: 60 requests spread over 6 slots');
  const six = freeSlots.slice(1, 7);
  const burst = Array.from({ length: 60 }, (_, i) => api('POST', '/api/appointments', {
    token: reception[i % 2], body: { slotId: String(six[i % 6]._id), patientId: patientIds[i % 12], reason: 'Burst test' } }));
  const burstRes = await Promise.all(burst);
  console.log(`  Responses: ${JSON.stringify(tally(burstRes))}`);
  const perSlot = await adminDb((db) => db.collection('appointments').aggregate([
    { $match: { slotId: { $in: six.map((s) => s._id) }, status: 'booked' } }, { $group: { _id: '$slotId', n: { $sum: 1 } } }]).toArray());
  check('Exactly 6 bookings succeeded - one per slot, never two', burstRes.filter((r) => r.status === 201).length === 6 && perSlot.length === 6 && perSlot.every((s) => s.n === 1));

  // ---------------------------------------------------------------- Test 3
  header('Test 3 - optimistic locking: doctor and admin edit the same slot');
  const fatima = await login('dr.fatima.al.khalifa@careslot.bh');
  const admin = await login('clinic.admin@careslot.bh');
  console.log(`  Both read the slot at version ${fSlot.version}, then send their change at the same time`);
  const [byDoctor, byAdmin] = await Promise.all([
    api('PATCH', `/api/slots/${fSlot._id}/status`, { token: fatima, body: { status: 'blocked', version: fSlot.version } }),
    api('PATCH', `/api/slots/${fSlot._id}/status`, { token: admin, body: { status: 'blocked', version: fSlot.version } }),
  ]);
  const loser = byDoctor.status === 409 ? byDoctor : byAdmin;
  console.log(`  doctor -> ${byDoctor.status}   admin -> ${byAdmin.status}   ${c.dim(`"${loser.data.error}" (current version ${loser.data.details?.current?.version})`)}`);
  check('One update wins, the other gets 409 "refresh and try again"', [byDoctor.status, byAdmin.status].sort().join() === '200,409');
  const lost = await api('PATCH', `/api/slots/${fSlot._id}/status`, { token: admin, body: { status: 'available', version: fSlot.version } });
  check('A stale version can never overwrite a newer change', lost.status === 409, `retry with old version -> ${lost.status}`);

  // ---------------------------------------------------------------- Test 4
  header('Test 4 - reschedule is all-or-nothing');
  const sara = patients[0];
  const mine = await api('GET', '/api/appointments?status=booked', { token: sara });
  const myAppt = mine.data[0];
  const takenSlot = await adminDb((db) => db.collection('slots').findOne({ doctorId: new ObjectId(myAppt.doctorId), status: 'booked', _id: { $ne: new ObjectId(myAppt.slotId) }, start: { $gt: new Date() } }))
    || await adminDb((db) => db.collection('slots').findOne({ status: 'booked', start: { $gt: new Date() } }));
  const rs = await api('PATCH', `/api/appointments/${myAppt._id}/reschedule`, { token: sara, body: { newSlotId: String(takenSlot._id) } });
  const state = await adminDb(async (db) => ({
    appt: await db.collection('appointments').findOne({ _id: new ObjectId(myAppt._id) }),
    oldSlot: await db.collection('slots').findOne({ _id: new ObjectId(myAppt.slotId) }),
  }));
  console.log(`  Reschedule to an already-booked slot -> ${rs.status} ${c.dim('"' + rs.data.error.split(' (')[0] + '"')}`);
  check('Appointment still points to its original slot', String(state.appt.slotId) === String(myAppt.slotId) && state.appt.status === 'booked');
  check('Original slot was NOT released (no half-finished change)', state.oldSlot.status === 'booked');

  // ---------------------------------------------------------------- Test 5
  header('Test 5 - transaction rollback after a crash in the middle');
  const victim = freeSlots[freeSlots.length - 1];
  const client = new MongoClient(process.env.MONGODB_ADMIN_URI);
  await client.connect();
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const db = client.db(process.env.DB_NAME || 'careslot');
      await db.collection('slots').updateOne({ _id: victim._id, status: 'available' }, { $set: { status: 'booked' }, $inc: { version: 1 } }, { session });
      console.log('  step 1: slot set to "booked" inside the transaction');
      throw new Error('simulated server crash before the appointment is inserted');
    });
  } catch (e) { console.log(`  step 2: ${c.red(e.message)}`); }
  await session.endSession();
  const v = await client.db(process.env.DB_NAME || 'careslot').collection('slots').findOne({ _id: victim._id });
  await client.close();
  check('Slot is still "available" - the partial change was rolled back', v.status === 'available' && v.version === victim.version, `status=${v.status}, version=${v.version}`);

  // ---------------------------------------------------------------- Test 6
  header('Test 6 - database safety net (partial unique index)');
  const dup = await adminDb(async (db) => {
    const a = await db.collection('appointments').findOne({ status: 'booked' });
    const { _id, ...copy } = a; // eslint-disable-line no-unused-vars
    try { await db.collection('appointments').insertOne({ ...copy, reason: 'buggy code path' }); return 'inserted'; } catch (e) { return `${e.code} ${e.codeName || ''} ${e.message.split(' dup key')[0].split('collection: ')[1] || ''}`; }
  });
  console.log(`  Direct insert of a second active appointment, same doctor + start -> ${c.red(dup)}`);
  check('MongoDB rejects the duplicate with E11000 even if the API has a bug', dup.startsWith('11000'));

  summary();
})().catch((e) => { console.error(e); process.exit(1); });
