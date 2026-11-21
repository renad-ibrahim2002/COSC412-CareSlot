// Input validation, NoSQL injection, authentication and transport-security checks.
const jwt = require('jsonwebtoken');
const { api, login, reseed, adminDb, check, summary, header, c } = require('./helpers');

(async () => {
  reseed();
  console.log(c.bold('CareSlot API - security tests'));
  const sara = await login('sara.al.hashimi@careslot.bh');

  header('NoSQL injection attempts');
  const inj = [
    ['Login bypass: password {"$ne": null}', 'POST', '/api/auth/login', { email: 'clinic.admin@careslot.bh', password: { $ne: null } }],
    ['Login bypass: email {"$gt": ""}', 'POST', '/api/auth/login', { email: { $gt: '' }, password: 'x' }],
    ['$where JavaScript injection in body', 'POST', '/api/appointments', { slotId: { $where: 'sleep(5000)' }, reason: 'x' }],
    ['Dotted key to reach a nested field', 'PATCH', '/api/slots/6a0000000000000000000000/status', { 'status.x': 1, version: 0 }],
    ['Operator in query string ?specialty[$ne]=', 'GET', '/api/doctors?specialty[$ne]=x', undefined],
    ['Regex injection ?specialty=.*', 'GET', '/api/doctors?specialty=.*', undefined],
  ];
  for (const [label, method, url, body] of inj) {
    const r = await api(method, url, { token: sara, body });
    const blocked = r.status === 400 || (label.startsWith('Regex') && r.status === 200 && r.data.length === 0);
    check(`${label.padEnd(44)} -> ${r.status}`, blocked, r.data.error ? (r.data.details ? r.data.details[0] : r.data.error) : `${r.data.length} results (treated as literal text)`);
  }

  header('Input validation (Joi)');
  const val = [
    ['Invalid ObjectId in URL', 'GET', '/api/appointments/123abc', undefined],
    ['Booking without a reason', 'POST', '/api/appointments', { slotId: '6a0000000000000000000000' }],
    ['Unknown field "status" when booking', 'POST', '/api/appointments', { slotId: '6a0000000000000000000000', reason: 'Check-up', status: 'completed' }],
    ['Weak password on registration', 'POST', '/api/auth/register', { name: 'Test User', email: 't@t.bh', phone: '+973 3333 4444', password: '12345678', dateOfBirth: '1990-01-01', gender: 'male' }],
    ['Script tag in a name field', 'POST', '/api/auth/register', { name: '<script>alert(1)</script>', email: 'x@x.bh', phone: '+973 3333 4444', password: 'Passw0rdPass', dateOfBirth: '1990-01-01', gender: 'male' }],
    ['Prescription with negative duration', 'POST', '/api/appointments/6a0000000000000000000000/prescriptions', { medications: [{ name: 'Ibuprofen', dosage: '400 mg', frequency: 'daily', durationDays: -3 }] }, 'doctor'],
  ];
  const doctor = await login('dr.fatima.al.khalifa@careslot.bh');
  for (const [label, method, url, body, who] of val) {
    const r = await api(method, url, { token: who === 'doctor' ? doctor : sara, body });
    check(`${label.padEnd(44)} -> ${r.status}`, r.status === 400,
      r.data.details ? r.data.details[0] : r.data.error);
  }
  let r = await api('POST', '/api/auth/login', { body: JSON.stringify({ email: 'a@b.bh', password: 'x'.repeat(30000) }), raw: true });
  check(`${'Oversized request body (30 KB)'.padEnd(44)} -> ${r.status}`, r.status === 413, r.data?.error);

  header('Authentication and tokens');
  const payload = jwt.decode(sara);
  const forged = jwt.sign({ ...payload, role: 'admin' }, 'guessed-secret');
  r = await api('GET', '/api/users', { token: forged });
  check(`${'JWT signed with a wrong secret (role=admin)'.padEnd(44)} -> ${r.status}`, r.status === 401, r.data.error);
  const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ ...payload, role: 'admin' })).toString('base64url')}.`;
  r = await api('GET', '/api/users', { token: none });
  check(`${'Unsigned "alg":"none" token'.padEnd(44)} -> ${r.status}`, r.status === 401, r.data.error);
  const expired = jwt.sign({ sub: payload.sub, role: payload.role, exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
  r = await api('GET', '/api/appointments', { token: expired });
  check(`${'Expired token'.padEnd(44)} -> ${r.status}`, r.status === 401, r.data.error);
  r = await api('GET', '/api/appointments');
  check(`${'No token'.padEnd(44)} -> ${r.status}`, r.status === 401, r.data.error);

  r = await api('POST', '/api/auth/login', { body: { email: 'nobody@careslot.bh', password: 'Wrong1234' } });
  const r2 = await api('POST', '/api/auth/login', { body: { email: 'sara.al.hashimi@careslot.bh', password: 'Wrong1234' } });
  check(`${'Same error: unknown email vs wrong password'.padEnd(44)} -> ${r.status}/${r2.status}`, r.data.error === r2.data.error, r.data.error);

  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await api('POST', '/api/auth/login', { body: { email: 'huda.isa@careslot.bh', password: `Guess${i}xyz` } })).status);
  check(`${'Brute force: 6 wrong passwords in a row'.padEnd(44)} -> ${codes.join(',')}`, codes[5] === 429, 'locked for 15 min');

  header('Data protection');
  const stored = await adminDb((db) => db.collection('users').findOne({ email: 'sara.al.hashimi@careslot.bh' }));
  check('Passwords stored as bcrypt hashes (cost 12)', /^\$2[aby]\$12\$/.test(stored.passwordHash), stored.passwordHash.slice(0, 29) + '...');
  const me = await api('GET', '/api/auth/me', { token: sara });
  check('passwordHash never returned by the API', !('passwordHash' in me.data));
  const invalid = await adminDb(async (db) => {
    try { await db.collection('users').insertOne({ name: 'Plain', email: 'p@p.bh', passwordHash: 'plaintext123', role: 'patient', isActive: true, createdAt: new Date() }); return 'inserted'; }
    catch (e) { return `${e.code} Document failed validation`; }
  });
  check('DB validator rejects a non-bcrypt password value', invalid.startsWith('121'), invalid);
  const h = (await api('GET', '/api/health')).headers;
  check('Security headers set by helmet', h.get('x-content-type-options') === 'nosniff' && !!h.get('strict-transport-security') && !h.get('x-powered-by'),
    `nosniff, HSTS="${h.get('strict-transport-security')}", no X-Powered-By`);
  const err = await api('GET', '/api/appointments/6a0000000000000000000000', { token: sara });
  check('Errors never expose stack traces or query details', !JSON.stringify(err.data).includes('at ') && Object.keys(err.data).join() === 'error', JSON.stringify(err.data));

  summary();
})().catch((e) => { console.error(e); process.exit(1); });
