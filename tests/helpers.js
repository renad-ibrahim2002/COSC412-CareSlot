// Small helpers shared by the test scripts (no test framework needed).
require('dotenv').config({ quiet: true });
const { execFileSync } = require('child_process');
const path = require('path');
const { MongoClient } = require('mongodb');

const BASE = process.env.API_URL || `http://localhost:${process.env.PORT || 3000}`;
const PASSWORD = 'CareSlot2026!';

const c = {
  green: (s) => `\x1b[32m${s}\x1b[0m`, red: (s) => `\x1b[31m${s}\x1b[0m`, yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`,
};

let passed = 0; let failed = 0;
function check(label, ok, extra = '') {
  if (ok) passed++; else failed++;
  console.log(`  ${ok ? c.green('PASS') : c.red('FAIL')}  ${label}${extra ? '  ' + c.dim(extra) : ''}`);
}
function summary() {
  console.log(`\n  ${c.bold('Result:')} ${c.green(passed + ' passed')}, ${failed ? c.red(failed + ' failed') : '0 failed'}`);
  if (failed) process.exitCode = 1;
}

async function api(method, url, { token, body, raw } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, headers: res.headers };
}

async function login(email, password = PASSWORD) {
  const r = await api('POST', '/api/auth/login', { body: { email, password } });
  if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.token;
}

function reseed() {
  try {
    execFileSync('node', [path.join(__dirname, '..', 'db', 'seed.js')], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    // show the real reason instead of a bare "Command failed"
    throw new Error(`Re-seeding the database failed:\n${String(e.stderr || e.message).trim()}`);
  }
}

async function adminDb(fn) {
  const client = new MongoClient(process.env.MONGODB_ADMIN_URI);
  await client.connect();
  try { return await fn(client.db(process.env.DB_NAME || 'careslot'), client); } finally { await client.close(); }
}

const header = (t) => console.log('\n' + c.bold(c.cyan(t)));
const line = (method, url, status, note = '') =>
  console.log(`  ${c.yellow(method.padEnd(6))}${url.padEnd(46)} ${status < 300 ? c.green(status) : c.red(status)}  ${note}`);

module.exports = { api, login, reseed, adminDb, check, summary, header, line, c, PASSWORD };
