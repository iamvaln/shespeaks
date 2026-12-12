// One-time login codes against a real Postgres: single use, 5 tries, expiry, purpose and mailbox. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import postgres from 'postgres';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = '';
let codes;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_codes_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  codes = await import('../../src/lib/login-codes.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});


const IP = '203.0.113.7';
const other = (c) => String((Number(c) + 1) % 1_000_000).padStart(6, '0');
const expire = (mailbox) => raw.unsafe(`update login_codes set expires_at = (now() at time zone 'utc') - interval '1 minute' where mailbox = '${mailbox}'`);

test('issue then verify: ok with payload, then single use', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a1@example.org', payload: { name: 'Ada', n: 2 } });
  assert.match(code, /^\d{6}$/);
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a1@example.org', code, ip: IP }), { ok: true, payload: { name: 'Ada', n: 2 } });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a1@example.org', code, ip: IP }), { wrong: true });
});

test('a new code voids the previous one', { skip }, async () => {
  const first = await codes.issueLoginCode({ purpose: 'coach', email: 'a2@example.org' });
  let second = await codes.issueLoginCode({ purpose: 'coach', email: 'a2@example.org' });
  while (second === first) second = await codes.issueLoginCode({ purpose: 'coach', email: 'a2@example.org' });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'coach', email: 'a2@example.org', code: first, ip: IP }), { wrong: true });
  const r = await codes.verifyLoginCode({ purpose: 'coach', email: 'a2@example.org', code: second, ip: IP });
  assert.equal(r.ok, true);
});

test('five wrong tries void the code, even for the right one', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a3@example.org' });
  for (let i = 0; i < codes.CODE_MAX_TRIES; i++) assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a3@example.org', code: other(code), ip: IP }), { wrong: true });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a3@example.org', code, ip: IP }), { wrong: true });
});

test('an expired code is wrong', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a4@example.org' });
  await expire('a4@example.org');
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a4@example.org', code, ip: IP }), { wrong: true });
});

test('purpose and mailbox must match', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'coach', email: 'a5@example.org' });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a5@example.org', code, ip: IP }), { wrong: true });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'coach', email: 'a6@example.org', code, ip: IP }), { wrong: true });
  assert.equal((await codes.verifyLoginCode({ purpose: 'coach', email: 'a5@example.org', code, ip: IP })).ok, true);
});

test('same mailbox by the Gmail rules', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'Jane.Doe+x@gmail.com' });
  assert.equal((await codes.verifyLoginCode({ purpose: 'candidate', email: 'janedoe@gmail.com', code, ip: IP })).ok, true);
});

test('the code is stored as a keyed hash, never in clear', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a7@example.org' });
  const [r] = await raw`select code_hash, mailbox from login_codes where mailbox = 'a7@example.org'`;
  assert.notEqual(r.code_hash, code);
  assert.equal(r.code_hash, codes.codeHash('candidate', 'a7@example.org', code));
  assert.match(r.code_hash, /^[0-9a-f]{64}$/);
});

test('malformed codes are wrong; spaces are ignored', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a8@example.org' });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a8@example.org', code: 'abc', ip: IP }), { wrong: true });
  assert.equal((await codes.verifyLoginCode({ purpose: 'candidate', email: 'a8@example.org', code: `${code.slice(0, 3)} ${code.slice(3)}`, ip: IP })).ok, true);
});

test('too many tries from one address are slowed down', { skip }, async () => {
  let last;
  for (let i = 0; i < 22; i++) last = await codes.verifyLoginCode({ purpose: 'candidate', email: 'a9@example.org', code: '000000', ip: '198.51.100.9' });
  assert.ok('retryAfterSec' in last);
});

test('concurrent wrong tries from many addresses use up the five tries; the right code then fails', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'b1@example.org' });
  const wrong = other(code);
  const rs = await Promise.all(Array.from({ length: 10 }, (_, n) => codes.verifyLoginCode({ purpose: 'candidate', email: 'b1@example.org', code: wrong, ip: `192.0.2.${n + 10}` })));
  assert.ok(rs.every((r) => r.wrong));
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'b1@example.org', code, ip: '192.0.2.99' }), { wrong: true });
});

test('concurrent tries with the right code open it once at most', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'coach', email: 'b2@example.org' });
  const rs = await Promise.all(Array.from({ length: 6 }, (_, n) => codes.verifyLoginCode({ purpose: 'coach', email: 'b2@example.org', code, ip: `192.0.2.${n + 100}` })));
  assert.equal(rs.filter((r) => r.ok).length, 1);
});
