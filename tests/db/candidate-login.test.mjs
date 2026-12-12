// Candidate sign-in by email and code against a real Postgres: what opens, what is refused, switching dossiers. Run: npm run test:db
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
let access;
let codes;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_clogin_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  access = await import('../../src/lib/access.ts');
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

const IP = '203.0.113.20';
const dossier = async (email, extra = '') => (await raw.unsafe(
  `insert into candidates (token, name, email, locale${extra ? ', completed_at' : ''}) values ('${crypto.randomBytes(8).toString('hex')}', 'Awa', '${email}', 'fr'${extra ? `, ${extra}` : ''}) returning id`))[0].id;
const finished = "now() at time zone 'utc'";

test('requestAccess sends the code only (no link), for a known address; nothing for an unknown one', { skip }, async () => {
  const sent = [];
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, loc, code }); });
  await dossier('r1@example.org');
  assert.deepEqual(await access.requestAccess('r1@example.org', IP), {});
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /^\d{6}$/);
  assert.equal(sent[0].to, 'r1@example.org');
  assert.deepEqual(await access.requestAccess('nobody-r1@example.org', IP), {});
  assert.equal(sent.length, 1, 'nothing sent for an unknown address');
});

test('unknown email and wrong code for a known email answer the same way', { skip }, async () => {
  await dossier('k1@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'k1@example.org' });
  const bad = code === '000000' ? '111111' : '000000';
  const known = await access.signInCandidate('k1@example.org', bad, IP);
  const unknown = await access.signInCandidate('nobody-k1@example.org', bad, IP);
  assert.deepEqual(known, { wrong: true });
  assert.deepEqual(unknown, known);
  assert.deepEqual(await access.signInCandidate('nobody-k1@example.org', code, IP), { wrong: true }, 'a code of another mailbox opens nothing');
});

test('right code: opens the unfinished dossier, else the most recent; email_verified_at set; others counted', { skip }, async () => {
  const done = await dossier('o1@example.org', finished);
  const open = await dossier('O1@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'o1@example.org' });
  const r = await access.signInCandidate('o1@example.org', code.slice(0, 3) + ' ' + code.slice(3), IP);
  assert.deepEqual(r, { ok: true, candidateId: open, next: '/interet', others: 1 });
  assert.notEqual((await raw`select email_verified_at from candidates where id = ${open}`)[0].email_verified_at, null);
  assert.deepEqual(await access.signInCandidate('o1@example.org', code, IP), { wrong: true }, 'a code works once');

  await raw`update candidates set completed_at = now() at time zone 'utc' where id = ${open}`;
  await raw`update candidates set created_at = created_at - interval '3 days' where id = ${done}`;
  const code2 = await codes.issueLoginCode({ purpose: 'candidate', email: 'o1@example.org' });
  assert.deepEqual(await access.signInCandidate('o1@example.org', code2, IP), { ok: true, candidateId: open, next: '/plan', others: 1 }, 'all finished: the most recent');

  const alone = await dossier('o2@example.org', finished);
  const code3 = await codes.issueLoginCode({ purpose: 'candidate', email: 'o2@example.org' });
  assert.deepEqual(await access.signInCandidate('o2@example.org', code3, IP), { ok: true, candidateId: alone, next: '/plan', others: 0 });
});

test('a valid code for a mailbox without dossier opens nothing', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'nodossier@example.org' });
  assert.deepEqual(await access.signInCandidate('nodossier@example.org', code, IP), { wrong: true });
});

const verify = (...ids) => raw.unsafe(`update candidates set email_verified_at = now() at time zone 'utc' where id in (${ids.join(',')})`);

test('a correct code verifies every dossier of the mailbox, not only the one it opens', { skip }, async () => {
  const done = await dossier('v1@example.org', finished);
  const open = await dossier('v1@example.org');
  const other = await dossier('v2@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'v1@example.org' });
  assert.equal((await access.signInCandidate('v1@example.org', code, IP)).ok, true);
  const at = async (id) => (await raw`select email_verified_at from candidates where id = ${id}`)[0].email_verified_at;
  assert.notEqual(await at(open), null);
  assert.notEqual(await at(done), null);
  assert.equal(await at(other), null, 'another mailbox is untouched');
});

test('an unverified dossier (made through the form) cannot list or switch to the dossiers of its mailbox', { skip }, async () => {
  const owner = await dossier('u@x.cm', finished);
  const stranger = await dossier('u@x.cm');
  const cand = (id) => ({ id, email: 'u@x.cm', email_verified_at: null });
  assert.equal(await access.switchDossier(stranger, owner), false);
  assert.deepEqual(await access.dossiersOfVerified(cand(stranger)), []);
  await verify(stranger);
  assert.equal(await access.switchDossier(stranger, owner), true);
  assert.equal((await access.dossiersOfVerified({ ...cand(stranger), email_verified_at: 'x' })).length, 2);
});

test('switchDossier: same mailbox only', { skip }, async () => {
  const a1 = await dossier('a@x.cm');
  const a2 = await dossier('A+2@x.cm', finished);
  const b1 = await dossier('b@x.cm');
  await verify(a1, b1);
  assert.equal(await access.switchDossier(a1, a2), true);
  assert.equal(await access.switchDossier(a1, a1), true);
  assert.equal(await access.switchDossier(a1, b1), false);
  assert.equal(await access.switchDossier(b1, a2), false);
  assert.equal(await access.switchDossier(a1, 999999999), false);
});
