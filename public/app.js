// CareSlot demo interface. Plain JavaScript, no framework.
// Every button calls the real API, so the server enforces all security:
// the page only decides what to SHOW for each role, never what is ALLOWED.
// All data is inserted with textContent (never innerHTML), so stored text
// cannot inject HTML or scripts into the page (XSS).
'use strict';

const TZ = 'Asia/Bahrain';
const DAYS_AHEAD = 14;
let token = sessionStorage.getItem('careslot.token');
let me = null;

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}
const fmt = (d) => new Date(d).toLocaleString('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtTime = (d) => new Date(d).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const isoDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const statusBadge = (s) => el('span', { class: `status ${s}` }, s);
const empty = (text) => el('div', { class: 'empty' }, text);

let toastTimer;
function toast(msg, kind = '') {
  const t = $('toast');
  t.textContent = msg; t.className = `toast ${kind}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (res.status === 401 && me) { logout(); toast('Session expired - please sign in again', 'error'); }
  if (!res.ok) {
    const err = new Error((data && (data.error || data.message)) || `Request failed (${res.status})`);
    err.status = res.status; throw err;
  }
  return data;
}

// Runs an action and shows a success or error message.
async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; } catch (e) { toast(e.message, 'error'); return undefined; }
}

// ---------- login / logout ----------
const VIEWS = { patient: 'patientView', receptionist: 'receptionView', doctor: 'doctorView', admin: 'adminView' };

function show(view) {
  for (const id of ['loginView', ...Object.values(VIEWS)]) $(id).classList.toggle('hidden', id !== view);
}

async function startSession() {
  try { me = await api('GET', '/api/auth/me'); } catch { logout(); return; }
  $('whoName').textContent = me.name; $('whoRole').textContent = me.role; $('who').classList.remove('hidden');
  show(VIEWS[me.role]);
  ({ patient: initPatient, receptionist: initReception, doctor: initDoctor, admin: initAdmin })[me.role]();
}

function logout() {
  token = null; me = null; sessionStorage.removeItem('careslot.token');
  $('who').classList.add('hidden'); show('loginView');
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await act(() => api('POST', '/api/auth/login', { email: $('email').value.trim(), password: $('password').value }));
  if (!r) return;
  token = r.token; sessionStorage.setItem('careslot.token', token); $('password').value = '';
  startSession();
});
document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
  $('email').value = b.dataset.email; $('password').value = 'CareSlot2026!'; $('password').focus();
}));
$('logoutBtn').addEventListener('click', logout);

// ---------- shared: doctor search + free slots over the next two weeks ----------
async function searchDoctors(q, listEl, onPick) {
  const docs = await act(() => api('GET', `/api/doctors${q ? `?q=${encodeURIComponent(q)}` : ''}`));
  listEl.replaceChildren();
  if (!docs) return;
  if (!docs.length) { listEl.append(empty('No doctors found.')); return; }
  for (const d of docs) {
    const item = el('div', { class: 'item clickable', onclick: () => {
      listEl.querySelectorAll('.item').forEach((i) => i.classList.remove('selected')); item.classList.add('selected'); onPick(d);
    } }, el('div', {}, el('strong', {}, d.name), el('div', { class: 'meta' }, d.specialty)));
    listEl.append(item);
  }
}

async function loadFreeSlots(doctor, listEl, onBook) {
  listEl.replaceChildren(empty('Loading free slots...'));
  const days = await Promise.all(Array.from({ length: DAYS_AHEAD }, (_, i) =>
    api('GET', `/api/doctors/${doctor._id}/slots?date=${isoDay(i)}`).catch(() => [])));
  const slots = days.flat().filter((s) => new Date(s.start) > new Date());
  listEl.replaceChildren();
  if (!slots.length) { listEl.append(empty(`No free slots in the next ${DAYS_AHEAD} days.`)); return; }
  for (const s of slots) listEl.append(el('button', { class: 'slot', type: 'button', onclick: () => onBook(s) }, fmt(s.start)));
}

// ---------- patient ----------
let patientDoctor = null;
function initPatient() {
  patientDoctor = null; $('slotPanel').classList.add('hidden'); $('doctorList').replaceChildren();
  searchDoctors('', $('doctorList'), pickPatientDoctor);
  loadMyAppointments(); loadMyPrescriptions();
}
$('searchForm').addEventListener('submit', (e) => { e.preventDefault(); searchDoctors($('searchQ').value.trim(), $('doctorList'), pickPatientDoctor); });

function pickPatientDoctor(d) {
  patientDoctor = d;
  $('slotTitle').textContent = `Free slots with ${d.name}`; $('slotPanel').classList.remove('hidden');
  loadFreeSlots(d, $('slotList'), async (slot) => {
    const reason = $('reason').value.trim();
    if (reason.length < 3) { toast('Please enter a reason for the visit (at least 3 characters)', 'error'); $('reason').focus(); return; }
    const ok = await act(() => api('POST', '/api/appointments', { slotId: slot._id, reason }), `Booked ${fmt(slot.start)} with ${d.name}`);
    if (ok) { $('reason').value = ''; pickPatientDoctor(d); loadMyAppointments(); }
  });
}

async function loadMyAppointments() {
  const rows = await act(() => api('GET', '/api/appointments'));
  const list = $('myAppts'); list.replaceChildren();
  if (!rows) return;
  if (!rows.length) { list.append(empty('No appointments yet.')); return; }
  for (const a of rows) {
    const active = a.status === 'booked';
    list.append(el('div', { class: 'item' },
      el('div', {},
        el('strong', {}, `${a.snapshot.doctorName}`), ' ', statusBadge(a.status),
        el('div', { class: 'meta' }, `${fmt(a.start)} · ${a.snapshot.specialty} · ${a.reason}`),
        a.visitNotes ? el('div', { class: 'diag' }, el('strong', {}, 'Diagnosis: '), a.visitNotes.diagnosis,
          a.visitNotes.notes ? el('div', { class: 'meta' }, a.visitNotes.notes) : null) : null),
      el('div', { class: 'actions' },
        active ? el('button', { class: 'btn btn-small btn-ghost', onclick: () => reschedulePatient(a) }, 'Reschedule') : null,
        active ? el('button', { class: 'btn btn-small btn-danger', onclick: () => cancelAppt(a, loadMyAppointments) }, 'Cancel') : null)));
  }
}

async function reschedulePatient(a) {
  if (!patientDoctor || String(patientDoctor._id) !== String(a.doctorId)) {
    const docs = await act(() => api('GET', '/api/doctors'));
    patientDoctor = docs && docs.find((d) => String(d._id) === String(a.doctorId));
    if (!patientDoctor) return;
  }
  $('slotTitle').textContent = `Pick a new time with ${patientDoctor.name} (rescheduling)`;
  $('slotPanel').classList.remove('hidden');
  loadFreeSlots(patientDoctor, $('slotList'), async (slot) => {
    const ok = await act(() => api('PATCH', `/api/appointments/${a._id}/reschedule`, { newSlotId: slot._id }), `Moved to ${fmt(slot.start)}`);
    if (ok) { pickPatientDoctor(patientDoctor); loadMyAppointments(); }
  });
  $('slotPanel').scrollIntoView({ behavior: 'smooth' });
}

async function cancelAppt(a, reload) {
  const ok = await act(() => api('PATCH', `/api/appointments/${a._id}/cancel`), 'Appointment cancelled - the slot is free again');
  if (ok) reload();
}

async function loadMyPrescriptions() {
  const rows = await act(() => api('GET', '/api/prescriptions'));
  const list = $('myRx'); list.replaceChildren();
  if (!rows) return;
  if (!rows.length) { list.append(empty('No prescriptions.')); return; }
  for (const p of rows) {
    list.append(el('div', { class: 'item' }, el('div', {},
      el('strong', {}, new Date(p.issuedAt).toLocaleDateString('en-GB', { timeZone: TZ })),
      ...p.medications.map((m) => el('div', { class: 'meta' }, `${m.name} - ${m.dosage}, ${m.frequency}, ${m.durationDays} days`)))));
  }
}

// ---------- receptionist ----------
let recPatient = null;
function initReception() {
  $('recDate').value = ''; loadReceptionAppointments();
  $('patientList').replaceChildren(); $('recBook').classList.add('hidden');
}
$('recDate').addEventListener('change', loadReceptionAppointments);
$('recAll').addEventListener('click', () => { $('recDate').value = ''; loadReceptionAppointments(); });

async function loadReceptionAppointments() {
  const date = $('recDate').value;
  const rows = await act(() => api('GET', `/api/appointments${date ? `?date=${date}` : ''}`));
  const list = $('recAppts'); list.replaceChildren();
  if (!rows) return;
  if (!rows.length) { list.append(empty('No appointments for this day.')); return; }
  for (const a of rows) {
    list.append(el('div', { class: 'item' },
      el('div', {},
        el('strong', {}, a.snapshot.patientName), ' ', statusBadge(a.status),
        el('div', { class: 'meta' }, `${fmt(a.start)} · ${a.snapshot.doctorName} (${a.snapshot.specialty})`),
        el('div', { class: 'meta' }, `Reason: ${a.reason}`)),
      el('div', { class: 'actions' },
        a.status === 'booked' ? el('button', { class: 'btn btn-small', onclick: () => statusAction(a, 'check-in', 'Patient checked in', loadReceptionAppointments) }, 'Check in') : null,
        a.status === 'booked' ? el('button', { class: 'btn btn-small btn-ghost', onclick: () => statusAction(a, 'no-show', 'Marked as no-show', loadReceptionAppointments) }, 'No-show') : null,
        a.status === 'booked' ? el('button', { class: 'btn btn-small btn-danger', onclick: () => cancelAppt(a, loadReceptionAppointments) }, 'Cancel') : null)));
  }
}

async function statusAction(a, action, msg, reload) {
  const ok = await act(() => api('PATCH', `/api/appointments/${a._id}/${action}`), msg);
  if (ok) reload();
}

$('patientSearch').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('patientQ').value.trim();
  const rows = await act(() => api('GET', `/api/patients${q ? `?q=${encodeURIComponent(q)}` : ''}`));
  const list = $('patientList'); list.replaceChildren();
  if (!rows) return;
  if (!rows.length) { list.append(empty('No patients found.')); return; }
  for (const p of rows) {
    const item = el('div', { class: 'item clickable', onclick: () => {
      list.querySelectorAll('.item').forEach((i) => i.classList.remove('selected')); item.classList.add('selected');
      recPatient = p; $('recBookTitle').textContent = `Book for ${p.name}`; $('recBook').classList.remove('hidden');
      $('recSlotPanel').classList.add('hidden'); searchDoctors('', $('recDoctorList'), pickRecDoctor);
    } }, el('div', {}, el('strong', {}, p.name), el('div', { class: 'meta' }, `${p.email} · ${p.phone || ''}`)));
    list.append(item);
  }
});
$('recDocSearch').addEventListener('submit', (e) => { e.preventDefault(); searchDoctors($('recDocQ').value.trim(), $('recDoctorList'), pickRecDoctor); });

function pickRecDoctor(d) {
  $('recSlotPanel').classList.remove('hidden');
  loadFreeSlots(d, $('recSlotList'), async (slot) => {
    const reason = $('recReason').value.trim() || 'Front-desk booking';
    const ok = await act(() => api('POST', '/api/appointments', { slotId: slot._id, patientId: recPatient._id, reason }),
      `Booked ${recPatient.name} with ${d.name} at ${fmt(slot.start)}`);
    if (ok) { pickRecDoctor(d); loadReceptionAppointments(); }
  });
}

// ---------- doctor ----------
function initDoctor() { $('docDate').value = ''; loadDoctorAppointments(); }
$('docDate').addEventListener('change', loadDoctorAppointments);
$('docAll').addEventListener('click', () => { $('docDate').value = ''; loadDoctorAppointments(); });

async function loadDoctorAppointments() {
  const date = $('docDate').value;
  const rows = await act(() => api('GET', `/api/appointments${date ? `?date=${date}` : ''}`));
  const list = $('docAppts'); list.replaceChildren();
  if (!rows) return;
  if (!rows.length) { list.append(empty('No appointments.')); return; }
  for (const a of rows) {
    const body = el('div', { style: 'flex:1' },
      el('strong', {}, a.snapshot.patientName), ' ', statusBadge(a.status),
      el('div', { class: 'meta' }, `${fmt(a.start)} · ${a.reason}`),
      a.visitNotes ? el('div', { class: 'diag' }, el('strong', {}, 'Diagnosis: '), a.visitNotes.diagnosis,
        a.visitNotes.notes ? el('div', { class: 'meta' }, a.visitNotes.notes) : null) : null);
    if (a.status === 'checked-in') body.append(completeForm(a));
    if (a.status === 'completed') body.append(prescriptionForm(a));
    list.append(el('div', { class: 'item' }, body,
      el('div', { class: 'actions' },
        a.status === 'booked' ? el('button', { class: 'btn btn-small btn-ghost', onclick: () => statusAction(a, 'no-show', 'Marked as no-show', loadDoctorAppointments) }, 'No-show') : null)));
  }
}

function completeForm(a) {
  const diag = el('input', { placeholder: 'Diagnosis (stored encrypted)', maxlength: '500' });
  const notes = el('input', { placeholder: 'Notes (optional)', maxlength: '2000' });
  return el('form', { class: 'notes-form', onsubmit: async (e) => {
    e.preventDefault();
    const ok = await act(() => api('PATCH', `/api/appointments/${a._id}/complete`, { diagnosis: diag.value.trim(), notes: notes.value.trim() }),
      'Visit completed - diagnosis encrypted before saving');
    if (ok) loadDoctorAppointments();
  } }, diag, notes, el('button', { class: 'btn btn-small', type: 'submit' }, 'Complete visit'));
}

function prescriptionForm(a) {
  const name = el('input', { placeholder: 'Medication', maxlength: '80' });
  const dosage = el('input', { placeholder: 'Dosage, e.g. 500 mg', maxlength: '40' });
  const freq = el('input', { placeholder: 'Frequency, e.g. twice daily', maxlength: '60' });
  const days = el('input', { placeholder: 'Days', type: 'number', min: '1', max: '365' });
  const form = el('form', { class: 'notes-form hidden', onsubmit: async (e) => {
    e.preventDefault();
    const ok = await act(() => api('POST', `/api/appointments/${a._id}/prescriptions`, {
      medications: [{ name: name.value.trim(), dosage: dosage.value.trim(), frequency: freq.value.trim(), durationDays: Number(days.value) }],
    }), 'Prescription issued');
    if (ok) form.reset();
  } }, name, dosage, freq, days, el('button', { class: 'btn btn-small', type: 'submit' }, 'Issue prescription'));
  const toggle = el('button', { class: 'btn btn-small btn-ghost', type: 'button', style: 'margin-top:6px', onclick: () => form.classList.toggle('hidden') }, 'Write prescription');
  return el('div', {}, toggle, form);
}

// ---------- admin ----------
function initAdmin() {
  const now = new Date(); $('repMonth').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  runReport(); loadAudit(); loadUsers();
}
$('repBtn').addEventListener('click', runReport);
$('auditBtn').addEventListener('click', loadAudit);

function table(caption, headers, rows) {
  return el('table', {}, el('caption', {}, caption),
    el('thead', {}, el('tr', {}, headers.map((h) => el('th', {}, h)))),
    el('tbody', {}, rows.length ? rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, c)))) : el('tr', {}, el('td', { colspan: headers.length, class: 'empty' }, 'No data'))));
}

async function runReport() {
  const [year, month] = $('repMonth').value.split('-').map(Number);
  const r = await act(() => api('GET', `/api/reports/monthly?year=${year}&month=${month}`));
  const out = $('report'); out.replaceChildren();
  if (!r) return;
  out.append(
    table('Appointments per specialty', ['Specialty', 'Appointments'], r.bySpecialty.map((x) => [x._id, x.appointments])),
    table('Appointments per status', ['Status', 'Count'], r.byStatus.map((x) => [x._id, x.count])),
    table('No-show rate per doctor', ['Doctor', 'Finished', 'No-shows', 'Rate'], r.noShowRateByDoctor.map((x) => [x.doctor, x.finished, x.noShows, `${Math.round(x.noShowRate * 100)}%`])),
    table('Busiest days', ['Day', 'Appointments'], (r.busiestDays || []).map((x) => [x.day, x.appointments])),
    table('Busiest hours (clinic time)', ['Hour', 'Appointments'], (r.busiestHours || []).map((x) => [x.hour, x.appointments])));
}

async function loadAudit() {
  const action = $('auditAction').value;
  const rows = await act(() => api('GET', `/api/audit-logs?limit=15${action ? `&action=${action}` : ''}`));
  const list = $('audit'); list.replaceChildren();
  if (!rows) return;
  if (!rows.length) { list.append(empty('No entries.')); return; }
  for (const l of rows) {
    list.append(el('div', { class: 'item' }, el('div', {},
      el('strong', {}, l.action), el('div', { class: 'meta' }, `${fmt(l.timestamp)}${l.collection ? ` · ${l.collection}` : ''}${l.details && l.details.path ? ` · ${l.details.method} ${l.details.path}` : ''}`))));
  }
}

async function loadUsers() {
  const rows = await act(() => api('GET', '/api/users'));
  const list = $('users'); list.replaceChildren();
  if (!rows) return;
  for (const u of rows.filter((x) => x.role !== 'patient')) {
    list.append(el('div', { class: 'item' },
      el('div', {}, el('strong', {}, u.name), ' ', el('span', { class: 'status' }, u.role),
        el('div', { class: 'meta' }, `${u.email}${u.isActive ? '' : ' · deactivated'}`)),
      el('div', { class: 'actions' }, u.isActive && String(u._id) !== String(me._id) && u.role !== 'doctor'
        ? el('button', { class: 'btn btn-small btn-danger', onclick: async () => {
          const ok = await act(() => api('PATCH', `/api/users/${u._id}/deactivate`), `${u.name} deactivated - their token stops working immediately`);
          if (ok) loadUsers();
        } }, 'Deactivate') : null)));
  }
}

// ---------- start ----------
if (token) startSession(); else show('loginView');
