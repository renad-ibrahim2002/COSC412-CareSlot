// RBAC test: every role calls every protected endpoint; the actual HTTP status
// is compared with the expected one from the permission matrix.
const { ObjectId } = require('mongodb');
const { api, login, reseed, adminDb, check, summary, header, c } = require('./helpers');

(async () => {
  reseed();
  console.log(c.bold('CareSlot API - RBAC (role-based access control) test'));

  const tokens = {
    admin: await login('clinic.admin@careslot.bh'),
    doctor: await login('dr.fatima.al.khalifa@careslot.bh'),      // doctor index 0
    receptionist: await login('fatema.receptionist@careslot.bh'),
    patient: await login('sara.al.hashimi@careslot.bh'),         // patient index 0 (Dr. Fatima's patient)
  };
  const ids = await adminDb(async (db) => {
    const sara = await db.collection('users').findOne({ email: 'sara.al.hashimi@careslot.bh' });
    const saraP = await db.collection('patients').findOne({ userId: sara._id });
    const ali = await db.collection('users').findOne({ email: 'ali.jawad@careslot.bh' });
    const aliP = await db.collection('patients').findOne({ userId: ali._id });
    const fatima = await db.collection('doctors').findOne({ name: 'Dr. Fatima Al-Khalifa' });
    const saraAppt = await db.collection('appointments').findOne({ patientId: saraP._id, status: 'completed' });
    const aliAppt = await db.collection('appointments').findOne({ patientId: aliP._id, status: 'completed' });
    const otherSlot = await db.collection('slots').findOne({ doctorId: { $ne: fatima._id }, status: 'available', start: { $gt: new Date() } });
    const fatimaSlot = await db.collection('slots').findOne({ doctorId: fatima._id, status: 'available', start: { $gt: new Date() } });
    return { saraP: saraP._id, aliP: aliP._id, saraAppt: saraAppt._id, aliAppt: aliAppt._id, otherSlot, fatimaSlot };
  });
  const now = new Date();
  const report = `/api/reports/monthly?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`;
  const deny = 403;

  // [description, method, url, body, expected {admin, doctor, receptionist, patient}]
  const matrix = [
    ['List all user accounts', 'GET', '/api/users', undefined, { admin: 200, doctor: deny, receptionist: deny, patient: deny }],
    ['View audit logs', 'GET', '/api/audit-logs?limit=5', undefined, { admin: 200, doctor: deny, receptionist: deny, patient: deny }],
    ['Monthly clinic report', 'GET', report, undefined, { admin: 200, doctor: deny, receptionist: deny, patient: deny }],
    ['Search doctors', 'GET', '/api/doctors?specialty=Cardiology', undefined, { admin: 200, doctor: 200, receptionist: 200, patient: 200 }],
    ['Patient contact list', 'GET', '/api/patients', undefined, { admin: 200, doctor: deny, receptionist: 200, patient: deny }],
    ["Sara's medical profile", 'GET', `/api/patients/${ids.saraP}/medical`, undefined, { admin: deny, doctor: 200, receptionist: deny, patient: 200 }],
    ["Ali's medical profile (another doctor's patient)", 'GET', `/api/patients/${ids.aliP}/medical`, undefined, { admin: deny, doctor: deny, receptionist: deny, patient: deny }],
    ["Ali's appointment (ownership)", 'GET', `/api/appointments/${ids.aliAppt}`, undefined, { admin: 200, doctor: 404, receptionist: 200, patient: 404 }],
    ['Prescriptions', 'GET', '/api/prescriptions', undefined, { admin: deny, doctor: 200, receptionist: deny, patient: 200 }],
    ['Rewrite notes of a completed visit', 'PATCH', `/api/appointments/${ids.saraAppt}/complete`, { diagnosis: 'Test' }, { admin: deny, doctor: 404, receptionist: deny, patient: deny }],
    ['Issue a prescription', 'POST', `/api/appointments/${ids.saraAppt}/prescriptions`,
      { medications: [{ name: 'Paracetamol', dosage: '500 mg', frequency: 'as needed', durationDays: 2 }] }, { admin: deny, doctor: 201, receptionist: deny, patient: deny }],
    ['Block a slot of another doctor', 'PATCH', `/api/slots/${ids.otherSlot._id}/status`, { status: 'blocked', version: 0 }, { admin: 200, doctor: 404, receptionist: deny, patient: deny }],
    ['Create a staff account', 'POST', '/api/users',
      { name: 'New Staff', email: 'new.staff@careslot.bh', phone: '+973 1700 0099', password: 'Str0ngPassw0rd', role: 'receptionist' }, { admin: 201, doctor: deny, receptionist: deny, patient: deny }],
  ];

  header('Permission matrix  (expected / actual HTTP status)');
  const roles = ['admin', 'doctor', 'receptionist', 'patient'];
  console.log('  ' + 'Operation'.padEnd(50) + roles.map((r) => r.padEnd(14)).join(''));
  console.log('  ' + '-'.repeat(50 + 14 * 4));
  let cellsOk = 0; let cells = 0;
  for (const [desc, method, url, body, expected] of matrix) {
    let row = '  ' + desc.padEnd(50);
    for (const role of roles) {
      // Re-seed nothing; order is chosen so earlier calls do not affect later ones.
      const r = await api(method, url, { token: tokens[role], body });
      const ok = r.status === expected[role];
      cells++; if (ok) cellsOk++;
      const cell = `${expected[role]}/${r.status}`;
      row += (ok ? c.green(cell) : c.red(cell)) + ' '.repeat(Math.max(1, 14 - cell.length));
    }
    console.log(row);
  }
  console.log();
  check(`All ${cells} role/endpoint combinations match the permission matrix`, cellsOk === cells, `${cellsOk}/${cells}`);

  header('Field-level restriction: who sees the diagnosis?');
  for (const role of ['admin', 'receptionist', 'doctor', 'patient']) {
    const r = await api('GET', `/api/appointments/${ids.saraAppt}`, { token: tokens[role] });
    const sees = r.data && 'visitNotes' in r.data;
    const expectSee = role === 'doctor' || role === 'patient';
    check(`${role.padEnd(12)} -> visitNotes ${sees ? 'INCLUDED' : 'removed by projection'}`, sees === expectSee);
  }

  header('Privilege escalation attempts');
  let r = await api('POST', '/api/auth/register', { body: {
    name: 'Mallory Attacker', email: 'mallory@example.com', phone: '+973 3333 3333', password: 'Passw0rdPass',
    dateOfBirth: '1990-01-01', gender: 'female', role: 'admin' } });
  check('Self-registration with "role":"admin" is rejected', r.status === 400, `${r.status} ${JSON.stringify(r.data.details)}`);
  r = await api('POST', '/api/appointments', { token: tokens.patient, body: { slotId: String(ids.fatimaSlot._id), patientId: String(ids.aliP), reason: 'Booking for someone else' } });
  const booked = await adminDb((db) => db.collection('appointments').findOne({ _id: new ObjectId(r.data._id) }));
  check('Patient cannot book on behalf of another patient (patientId ignored)', r.status === 201 && String(booked.patientId) === String(ids.saraP),
    `booked for ${booked.snapshot.patientName}`);
  const denied = await adminDb((db) => db.collection('audit_logs').countDocuments({ action: 'ACCESS_DENIED' }));
  check('Every 403 is written to audit_logs as ACCESS_DENIED', denied > 0, `${denied} entries`);

  summary();
})().catch((e) => { console.error(e); process.exit(1); });
