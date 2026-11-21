// End-to-end CRUD walkthrough through the API: one appointment's whole life cycle.
const { api, login, reseed, adminDb, check, summary, header, line, c } = require('./helpers');

(async () => {
  reseed();
  console.log(c.bold('CareSlot API - CRUD integration test'));
  const sara = await login('sara.al.hashimi@careslot.bh');
  const reception = await login('fatema.receptionist@careslot.bh');
  const drNoor = await login('dr.noor.abdulla@careslot.bh');
  const admin = await login('clinic.admin@careslot.bh');

  header('READ - search doctors and free slots');
  let r = await api('GET', '/api/doctors?q=dermatology', { token: sara });
  line('GET', '/api/doctors?q=dermatology', r.status, `${r.data.length} doctors (text index): ${r.data.map((d) => d.name).join(', ')}`);
  check('text search returns the dermatologists', r.status === 200 && r.data.length === 2);
  const noor = r.data.find((d) => d.name === 'Dr. Noor Abdulla');

  const date = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  r = await api('GET', `/api/doctors/${noor._id}/slots?date=${date}`, { token: sara });
  line('GET', `/api/doctors/:id/slots?date=${date}`, r.status, `${r.data.length} free slots`);
  check('free slots listed for the date', r.status === 200 && r.data.length === 2);
  const [slot1, slot2] = r.data;

  header('CREATE - patient books an appointment (transaction)');
  r = await api('POST', '/api/appointments', { token: sara, body: { slotId: slot1._id, reason: 'Rash on both arms' } });
  line('POST', '/api/appointments', r.status, `status=${r.data.status}, start=${r.data.start}`);
  check('appointment created with name snapshot', r.status === 201 && r.data.snapshot.doctorName === 'Dr. Noor Abdulla');
  const apptId = r.data._id;
  const slotAfter = await adminDb((db) => db.collection('slots').findOne({ _id: new (require('mongodb').ObjectId)(slot1._id) }));
  check('slot booked + version bumped in the same transaction', slotAfter.status === 'booked' && slotAfter.version === 1,
    `slot.status=${slotAfter.status}, version=${slotAfter.version}`);

  header('UPDATE - reschedule, check-in, complete with visit notes');
  r = await api('PATCH', `/api/appointments/${apptId}/reschedule`, { token: sara, body: { newSlotId: slot2._id } });
  line('PATCH', '/api/appointments/:id/reschedule', r.status, `moved to ${r.data.start}`);
  check('rescheduled to the new slot', r.status === 200 && r.data.slotId === slot2._id);
  const freed = await adminDb((db) => db.collection('slots').findOne({ _id: new (require('mongodb').ObjectId)(slot1._id) }));
  check('old slot released in the same transaction', freed.status === 'available', `old slot.status=${freed.status}`);

  r = await api('PATCH', `/api/appointments/${apptId}/check-in`, { token: reception });
  line('PATCH', '/api/appointments/:id/check-in', r.status, `status=${r.data.status} (receptionist)`);
  check('receptionist checked the patient in', r.status === 200 && r.data.status === 'checked-in');

  r = await api('PATCH', `/api/appointments/${apptId}/complete`, { token: drNoor, body: { diagnosis: 'Contact dermatitis', notes: 'Avoid new detergent; review in 2 weeks.' } });
  line('PATCH', '/api/appointments/:id/complete', r.status, `status=${r.data.status}, diagnosis="${r.data.visitNotes?.diagnosis}"`);
  check('doctor completed the visit with notes', r.status === 200 && r.data.visitNotes.diagnosis === 'Contact dermatitis');

  r = await api('POST', `/api/appointments/${apptId}/prescriptions`, { token: drNoor,
    body: { medications: [{ name: 'Hydrocortisone cream 1%', dosage: 'thin layer', frequency: 'twice daily', durationDays: 10 }] } });
  line('POST', '/api/appointments/:id/prescriptions', r.status, `${r.data.medications?.length} medication(s)`);
  check('prescription issued', r.status === 201);

  r = await api('GET', '/api/prescriptions', { token: sara });
  line('GET', '/api/prescriptions', r.status, `patient sees ${r.data.length} of her own prescriptions`);
  check('patient reads her prescriptions', r.status === 200 && r.data.every((p) => p.patientId === r.data[0].patientId));

  header('DELETE - soft deletes only');
  const freeSlots = (await api('GET', `/api/doctors/${noor._id}/slots?date=${date}`, { token: sara })).data;
  const b = await api('POST', '/api/appointments', { token: sara, body: { slotId: freeSlots[0]._id, reason: 'Follow-up visit' } });
  r = await api('PATCH', `/api/appointments/${b.data._id}/cancel`, { token: sara });
  line('PATCH', '/api/appointments/:id/cancel', r.status, `status=${r.data.status} (record kept, slot freed)`);
  const kept = await adminDb((db) => db.collection('appointments').countDocuments({ _id: new (require('mongodb').ObjectId)(b.data._id) }));
  check('cancelled appointment still stored (soft delete)', r.status === 200 && r.data.status === 'cancelled' && kept === 1);

  const users = (await api('GET', '/api/users', { token: admin })).data;
  const ameena = users.find((u) => u.email === 'ameena.receptionist@careslot.bh');
  const ameenaToken = await login('ameena.receptionist@careslot.bh');
  r = await api('PATCH', `/api/users/${ameena._id}/deactivate`, { token: admin });
  line('PATCH', '/api/users/:id/deactivate', r.status, `isActive=${r.data.isActive}`);
  const after = await api('GET', '/api/appointments', { token: ameenaToken });
  check('deactivated account loses access immediately (old token rejected)', r.status === 200 && after.status === 401, `old token -> ${after.status}`);

  header('READ - admin monthly report (aggregation)');
  const now = new Date();
  r = await api('GET', `/api/reports/monthly?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`, { token: admin });
  line('GET', '/api/reports/monthly', r.status, `${r.data.bySpecialty?.length} specialties, statuses: ${r.data.byStatus?.map((s) => s._id + '=' + s.count).join(' ')}`);
  check('report aggregation returns facets', r.status === 200 && Array.isArray(r.data.noShowRateByDoctor));

  summary();
})().catch((e) => { console.error(e); process.exit(1); });
