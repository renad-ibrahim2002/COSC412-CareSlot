// CareSlot seed script for the API (Node.js version of careslot_seed.js from Progress Report 1).
// Recreates the collections with their $jsonSchema validators and indexes,
// then inserts mock data. Dates are relative to "now", so the future slots
// are always bookable whenever the script is run.
//
// Run as the admin user (it needs createCollection/createIndex/drop):
//   node db/seed.js
require('dotenv').config({ quiet: true });
const { MongoClient, ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const { ensureEncryption } = require('./setup-encryption');
const fe = require('../src/utils/fieldEncryption');

const DB = process.env.DB_NAME || 'careslot';
const SEED_PASSWORD = 'CareSlot2026!'; // demo accounts only
const ACTIONS = ['LOGIN', 'LOGIN_FAILED', 'REGISTER', 'CREATE_USER', 'DEACTIVATE_USER', 'BOOK', 'RESCHEDULE', 'CANCEL',
  'CHECK_IN', 'COMPLETE', 'NO_SHOW', 'ISSUE_PRESCRIPTION', 'BLOCK_SLOT', 'UNBLOCK_SLOT', 'GENERATE_SLOTS', 'UPDATE_DOCTOR', 'ACCESS_DENIED'];
const APPT_STATUS = ['booked', 'checked-in', 'completed', 'cancelled', 'no-show'];

const validators = {
  users: { $jsonSchema: {
    bsonType: 'object', required: ['name', 'email', 'passwordHash', 'role', 'isActive', 'createdAt'],
    properties: {
      name: { bsonType: 'string', minLength: 2, maxLength: 80 },
      email: { bsonType: 'string', pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
      phone: { bsonType: 'string' },
      passwordHash: { bsonType: 'string', pattern: '^\\$2[aby]\\$' }, // must be a bcrypt hash, never plain text
      role: { enum: ['admin', 'doctor', 'receptionist', 'patient'] },
      isActive: { bsonType: 'bool' },
      createdAt: { bsonType: 'date' },
    } } },
  patients: { $jsonSchema: {
    bsonType: 'object', required: ['userId', 'dateOfBirth', 'gender'],
    properties: {
      userId: { bsonType: 'objectId' }, dateOfBirth: { bsonType: 'date' }, gender: { enum: ['female', 'male'] },
      bloodType: { enum: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] },
      allergies: { bsonType: 'array', items: { bsonType: 'string' } },
      chronicConditions: { bsonType: 'array', items: { bsonType: 'string' } },
      emergencyContact: { bsonType: 'object', required: ['name', 'phone'], properties: { name: { bsonType: 'string' }, phone: { bsonType: 'string' } } },
    } } },
  doctors: { $jsonSchema: {
    bsonType: 'object', required: ['userId', 'name', 'specialty', 'licenseNo', 'workingHours', 'slotLength'],
    properties: {
      userId: { bsonType: 'objectId' }, name: { bsonType: 'string' }, specialty: { bsonType: 'string' }, licenseNo: { bsonType: 'string' },
      workingHours: { bsonType: 'array', maxItems: 7, items: { bsonType: 'object', required: ['day', 'start', 'end'],
        properties: { day: { enum: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] }, start: { bsonType: 'string' }, end: { bsonType: 'string' } } } },
      slotLength: { bsonType: 'int', minimum: 10, maximum: 120 },
    } } },
  slots: {
    $jsonSchema: { bsonType: 'object', required: ['doctorId', 'start', 'end', 'status', 'version'],
      properties: { doctorId: { bsonType: 'objectId' }, start: { bsonType: 'date' }, end: { bsonType: 'date' },
        status: { enum: ['available', 'booked', 'blocked'] }, version: { bsonType: ['int', 'long'], minimum: 0 } } },
    $expr: { $gt: ['$end', '$start'] },
  },
  appointments: { $jsonSchema: {
    bsonType: 'object', required: ['patientId', 'doctorId', 'slotId', 'start', 'status', 'reason', 'snapshot', 'createdBy', 'updatedAt'],
    properties: {
      patientId: { bsonType: 'objectId' }, doctorId: { bsonType: 'objectId' }, slotId: { bsonType: 'objectId' }, start: { bsonType: 'date' },
      status: { enum: APPT_STATUS }, reason: { bsonType: 'string', maxLength: 300 },
      snapshot: { bsonType: 'object', required: ['patientName', 'doctorName', 'specialty'] },
      // diagnosis must be CSFLE ciphertext (BSON Binary subtype 6): a plaintext diagnosis is rejected by the database itself
      visitNotes: { bsonType: 'object', required: ['diagnosis'], properties: { diagnosis: { bsonType: 'binData' }, notes: { bsonType: 'string' } } },
      createdBy: { bsonType: 'objectId' }, updatedAt: { bsonType: 'date' },
    } } },
  prescriptions: { $jsonSchema: {
    bsonType: 'object', required: ['appointmentId', 'patientId', 'doctorId', 'issuedAt', 'medications'],
    properties: {
      appointmentId: { bsonType: 'objectId' }, patientId: { bsonType: 'objectId' }, doctorId: { bsonType: 'objectId' }, issuedAt: { bsonType: 'date' },
      medications: { bsonType: 'array', minItems: 1, items: { bsonType: 'object', required: ['name', 'dosage', 'frequency', 'durationDays'],
        properties: { name: { bsonType: 'string' }, dosage: { bsonType: 'string' }, frequency: { bsonType: 'string' },
          durationDays: { bsonType: ['int', 'long', 'double'], minimum: 1 } } } },
    } } },
  audit_logs: { $jsonSchema: {
    bsonType: 'object', required: ['action', 'timestamp'],
    properties: { userId: { bsonType: ['objectId', 'null'] }, action: { enum: ACTIONS }, collection: { bsonType: ['string', 'null'] },
      documentId: { bsonType: ['objectId', 'null'] }, timestamp: { bsonType: 'date' }, details: { bsonType: 'object' } } } },
};

const indexes = {
  users: [[{ email: 1 }, { unique: true, name: 'uniq_email' }]],
  doctors: [[{ name: 'text', specialty: 'text' }, { name: 'doctor_text' }], [{ licenseNo: 1 }, { unique: true }], [{ userId: 1 }, { unique: true }]],
  patients: [[{ userId: 1 }, { unique: true }]],
  slots: [[{ doctorId: 1, start: 1 }, { unique: true, name: 'uniq_doctor_start' }], [{ doctorId: 1, status: 1, start: 1 }, { name: 'doctor_status_start' }]],
  appointments: [
    [{ doctorId: 1, start: 1 }, { unique: true, name: 'uniq_active_booking', partialFilterExpression: { status: { $in: ['booked', 'checked-in'] } } }],
    [{ patientId: 1, start: -1 }, { name: 'patient_history' }],
  ],
  prescriptions: [[{ patientId: 1, issuedAt: -1 }, { name: 'patient_rx_history' }]],
  audit_logs: [[{ userId: 1, timestamp: -1 }, { name: 'user_actions' }], [{ timestamp: 1 }, { name: 'ttl_6_years', expireAfterSeconds: 6 * 365 * 24 * 3600 }]],
};

const DOCTORS = [
  ['Dr. Fatima Al-Khalifa', 'Family Medicine'], ['Dr. Ahmed Al-Mahmood', 'Cardiology'], ['Dr. Maryam Hasan', 'Dermatology'],
  ['Dr. Yusuf Al-Sayed', 'Pediatrics'], ['Dr. Noor Abdulla', 'Dermatology'], ['Dr. Hamad Al-Jalahma', 'Orthopedics'],
  ['Dr. Zainab Mansoor', 'Gynecology'], ['Dr. Khalid Bucheeri', 'ENT'], ['Dr. Layla Al-Aali', 'Ophthalmology'], ['Dr. Omar Fakhro', 'Family Medicine'],
];
const PATIENTS = [
  ['Sara Al-Hashimi', 'female', 'O+'], ['Ali Jawad', 'male', 'A+'], ['Huda Isa', 'female', 'B+'], ['Mohammed Saleh', 'male', 'O-'],
  ['Aisha Rashid', 'female', 'AB+'], ['Hassan Ebrahim', 'male', 'A-'], ['Reem Al-Qassab', 'female', 'O+'], ['Jassim Al-Doseri', 'male', 'B-'],
  ['Mariam Taher', 'female', 'A+'], ['Abdulla Kooheji', 'male', 'O+'], ['Dana Al-Zayani', 'female', 'AB-'], ['Salman Hubail', 'male', 'B+'],
];
const RX = [
  ['Amoxicillin', '500 mg', '3 times daily', 7], ['Ibuprofen', '400 mg', 'every 8 hours as needed', 5], ['Cetirizine', '10 mg', 'once daily', 14],
  ['Hydrocortisone cream 1%', 'thin layer', 'twice daily', 10], ['Atorvastatin', '20 mg', 'once daily at night', 90], ['Paracetamol', '500 mg', 'every 6 hours as needed', 3],
];
const DIAG = ['Acute pharyngitis', 'Hypertension follow-up', 'Atopic dermatitis', 'Viral upper respiratory infection',
  'Contact dermatitis', 'Lower back strain', 'Routine antenatal check', 'Otitis media'];

const email = (name, domain = 'careslot.bh') => `${name.toLowerCase().replace(/^dr\. /, 'dr.').replace(/[^a-z.]+/g, '.').replace(/\.+/g, '.')}@${domain}`;
const day = (offset, hh, mm = 0) => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + offset, hh, mm)); };

(async () => {
  const client = new MongoClient(process.env.MONGODB_ADMIN_URI);
  await client.connect();
  // Encryption key vault + data key (kept across re-seeds: the key vault is in its own database)
  await ensureEncryption(client);
  fe.init(client);
  const db = client.db(DB);

  // 1. Collections + validators (validationAction "error": invalid documents are rejected)
  await db.dropDatabase();
  for (const [name, validator] of Object.entries(validators)) {
    await db.createCollection(name, { validator, validationLevel: 'strict', validationAction: 'error' });
  }
  for (const [coll, list] of Object.entries(indexes)) {
    for (const [keys, opts] of list) await db.collection(coll).createIndex(keys, opts);
  }

  // 2. Users (25): 1 admin, 2 receptionists, 10 doctors, 12 patients
  const hash = await bcrypt.hash(SEED_PASSWORD, 12);
  const created = day(-60, 6);
  const mk = (name, role, phone) => ({ _id: new ObjectId(), name, email: email(name), phone, passwordHash: hash, role, isActive: true, createdAt: created });
  const admin = mk('Clinic Admin', 'admin', '+973 1700 0001');
  const receptionists = [mk('Fatema Receptionist', 'receptionist', '+973 1700 0002'), mk('Ameena Receptionist', 'receptionist', '+973 1700 0003')];
  const doctorUsers = DOCTORS.map(([n], i) => mk(n, 'doctor', `+973 1700 01${String(i).padStart(2, '0')}`));
  const patientUsers = PATIENTS.map(([n], i) => mk(n, 'patient', `+973 3600 00${String(i).padStart(2, '0')}`));
  await db.collection('users').insertMany([admin, ...receptionists, ...doctorUsers, ...patientUsers]);

  // 3. Profiles
  const week = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'].map((d) => ({ day: d, start: '08:00', end: '13:00' }));
  const doctors = DOCTORS.map(([name, specialty], i) => ({
    _id: new ObjectId(), userId: doctorUsers[i]._id, name, specialty, licenseNo: `NHRA-${48210 + i}`,
    bio: `${specialty} specialist at CareSlot clinic.`, workingHours: week, slotLength: 30,
  }));
  await db.collection('doctors').insertMany(doctors);
  const patients = PATIENTS.map(([, gender, bloodType], i) => ({
    _id: new ObjectId(), userId: patientUsers[i]._id, dateOfBirth: new Date(Date.UTC(1975 + i * 2, i % 12, 5 + i)), gender, bloodType,
    allergies: i % 3 === 0 ? ['Penicillin'] : [], chronicConditions: i % 4 === 1 ? ['Hypertension'] : [],
    emergencyContact: { name: `Relative of ${PATIENTS[i][0].split(' ')[0]}`, phone: `+973 3900 00${String(i).padStart(2, '0')}` },
  }));
  await db.collection('patients').insertMany(patients);

  // 4. Slots (40): per doctor, 2 past (7 days ago) + 2 future (5 days ahead)
  const slots = [];
  doctors.forEach((d) => {
    for (const [off, hh, mm] of [[-7, 9, 0], [-7, 9, 30], [5, 10, 0], [5, 10, 30]]) {
      const start = day(off, hh, mm);
      slots.push({ _id: new ObjectId(), doctorId: d._id, start, end: new Date(start.getTime() + 30 * 60000), status: 'available', version: 0 });
    }
  });
  const slotOf = (doctorIdx, k) => slots[doctorIdx * 4 + k];

  // 5. Appointments (12): 8 completed, 1 no-show, 1 cancelled, 2 booked (future)
  const plan = [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((d) => ({ d, k: 0, status: 'completed' })),
    { d: 8, k: 0, status: 'no-show' }, { d: 9, k: 0, status: 'cancelled' },
    { d: 0, k: 2, status: 'booked' }, { d: 1, k: 2, status: 'booked' },
  ];
  const appts = await Promise.all(plan.map(async ({ d, k, status }, i) => {
    const slot = slotOf(d, k);
    if (status !== 'cancelled') slot.status = 'booked';
    slot.version = status === 'cancelled' ? 2 : 1;
    const a = {
      _id: new ObjectId(), patientId: patients[i]._id, doctorId: doctors[d]._id, slotId: slot._id, start: slot.start, status,
      reason: ['Sore throat', 'Blood pressure check', 'Skin rash', 'Fever and cough', 'Itchy skin', 'Back pain', 'Routine check-up', 'Ear pain',
        'Eye irritation', 'General consultation', 'Annual physical', 'Chest discomfort'][i],
      snapshot: { patientName: PATIENTS[i][0], doctorName: doctors[d].name, specialty: doctors[d].specialty },
      createdBy: i % 2 ? receptionists[0]._id : patientUsers[i]._id, createdAt: day(-10, 6), updatedAt: day(-7, 10),
    };
    if (status === 'completed') a.visitNotes = { diagnosis: await fe.encryptDiagnosis(DIAG[i]), notes: 'Advised rest and fluids; review if symptoms persist.' };
    return a;
  }));
  await db.collection('slots').insertMany(slots);
  await db.collection('appointments').insertMany(appts);

  // 6. Prescriptions (12): one per completed visit + 4 extra on the first four
  const completed = appts.filter((a) => a.status === 'completed');
  const rx = [...completed, ...completed.slice(0, 4)].map((a, i) => ({
    _id: new ObjectId(), appointmentId: a._id, patientId: a.patientId, doctorId: a.doctorId, issuedAt: new Date(a.start.getTime() + 25 * 60000),
    medications: [{ name: RX[i % 6][0], dosage: RX[i % 6][1], frequency: RX[i % 6][2], durationDays: RX[i % 6][3] }],
  }));
  await db.collection('prescriptions').insertMany(rx);

  // 7. Audit logs (12): one BOOK entry per appointment
  await db.collection('audit_logs').insertMany(appts.map((a) => ({
    userId: a.createdBy, action: 'BOOK', collection: 'appointments', documentId: a._id, timestamp: a.createdAt, details: { slotId: a.slotId, source: 'seed' },
  })));

  const counts = {};
  for (const c of Object.keys(validators)) counts[c] = await db.collection(c).countDocuments();
  console.log('Seed complete:', counts);
  console.log(`All demo accounts use the password ${SEED_PASSWORD}`);
  await client.close();
})().catch((e) => { console.error(e); process.exit(1); });
