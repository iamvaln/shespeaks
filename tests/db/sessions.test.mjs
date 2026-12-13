// Server-side sessions against a real Postgres: hashed key, idle and absolute limits, touch throttle, revocation, purge. Run: npm run test:db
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
let sessions;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_sessions_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  sessions = await import('../../src/lib/sessions.ts');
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

async function candidate() {
  const [{ id }] = await raw`insert into candidates (name) values ('Test') returning id`;
  return id;
}
async function coach(active = 1) {
  const [{ id }] = await raw`insert into coaches (email, name, active) values (${`c${crypto.randomBytes(4).toString('hex')}@example.org`}, 'Coach', ${active}) returning id`;
  return id;
}
const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');
const row = async (k) => (await raw`select * from sessions where token_hash = ${hash(k)}`)[0];
const ago = (k, col, interval) => raw.unsafe(`update sessions set ${col} = (now() at time zone 'utc') - interval '${interval}' where token_hash = '${hash(k)}'`);

test('createSession stores only the sha256 of the key', { skip }, async () => {
  const cid = await candidate();
  const key = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  assert.ok(key.length >= 43);
  const r = await row(key);
  assert.notEqual(r.token_hash, key);
  assert.equal(r.token_hash, hash(key));
  assert.equal(r.candidate_id, cid);
  assert.equal(r.coach_id, null);
});

test('readSession finds a session and refuses unknown keys', { skip }, async () => {
  const cid = await candidate();
  const key = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  const s = await sessions.readSession(key);
  assert.equal(s.subject, 'candidate');
  assert.equal(s.candidateId, cid);
  assert.ok(Number.isInteger(s.id));
  assert.equal(await sessions.readSession('nope'), null);
  assert.equal(await sessions.readSession(undefined), null);
  assert.equal(await sessions.readSession(''), null);
  const kid = await coach();
  const ck = await sessions.createSession({ subject: 'coach', coachId: kid });
  const c = await sessions.readSession(ck);
  assert.equal(c.subject, 'coach');
  assert.equal(c.coachId, kid);
});

test('idle for more than 7 days: refused; 6 days: accepted and touched', { skip }, async () => {
  const cid = await candidate();
  const key = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  await ago(key, 'last_seen_at', '7 days 1 minute');
  assert.equal(await sessions.readSession(key), null);
  await ago(key, 'last_seen_at', '6 days');
  assert.ok(await sessions.readSession(key));
  const [{ age }] = await raw`select extract(epoch from (now() at time zone 'utc') - last_seen_at) as age from sessions where token_hash = ${hash(key)}`;
  assert.ok(Number(age) < 60, `last_seen_at moved to now (age ${age}s)`);
});

test('older than 30 days: refused even when recently seen', { skip }, async () => {
  const cid = await candidate();
  const key = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  await raw.unsafe(`update sessions set created_at = (now() at time zone 'utc') - interval '30 days 1 minute', last_seen_at = now() at time zone 'utc', expires_at = (now() at time zone 'utc') - interval '1 minute' where token_hash = '${hash(key)}'`);
  assert.equal(await sessions.readSession(key), null);
  // the limit is computed from created_at, not trusted from expires_at alone
  await raw.unsafe(`update sessions set expires_at = (now() at time zone 'utc') + interval '10 days' where token_hash = '${hash(key)}'`);
  assert.equal(await sessions.readSession(key), null);
});

test('last_seen_at is written at most once an hour', { skip }, async () => {
  const cid = await candidate();
  const key = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  await ago(key, 'last_seen_at', '2 hours');
  await sessions.readSession(key);
  const first = (await row(key)).last_seen_at.getTime();
  await new Promise((r) => setTimeout(r, 30));
  await sessions.readSession(key);
  const second = (await row(key)).last_seen_at.getTime();
  assert.equal(second, first);
  await ago(key, 'last_seen_at', '30 minutes');
  await sessions.readSession(key);
  const [{ age }] = await raw`select extract(epoch from (now() at time zone 'utc') - last_seen_at) as age from sessions where token_hash = ${hash(key)}`;
  assert.ok(Number(age) > 1500, 'a read within the hour does not touch');
});

test('revokeSession and the per-owner revocations', { skip }, async () => {
  const cid = await candidate();
  const k1 = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  await sessions.revokeSession(k1);
  assert.equal(await sessions.readSession(k1), null);
  await sessions.revokeSession('nope'); // no error

  const a = await coach();
  const b = await coach();
  const a1 = await sessions.createSession({ subject: 'coach', coachId: a });
  const a2 = await sessions.createSession({ subject: 'coach', coachId: a });
  const b1 = await sessions.createSession({ subject: 'coach', coachId: b });
  await sessions.revokeCoachSessions(a);
  assert.equal(await sessions.readSession(a1), null);
  assert.equal(await sessions.readSession(a2), null);
  assert.ok(await sessions.readSession(b1));

  const c1 = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  const other = await candidate();
  const o1 = await sessions.createSession({ subject: 'candidate', candidateId: other });
  await sessions.revokeCandidateSessions(cid);
  assert.equal(await sessions.readSession(c1), null);
  assert.ok(await sessions.readSession(o1));
});

test('a coach who is no longer active has no session, without any revoke', { skip }, async () => {
  const id = await coach();
  const key = await sessions.createSession({ subject: 'coach', coachId: id });
  assert.ok(await sessions.readSession(key));
  await raw`update coaches set active = 0 where id = ${id}`;
  assert.equal(await sessions.readSession(key), null);
  assert.equal((await row(key)).revoked_at, null);
});

test('purgeSessions removes what ended more than 30 days ago', { skip }, async () => {
  const cid = await candidate();
  const old = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  const recent = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  const expired = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  const live = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  await ago(old, 'revoked_at', '31 days');
  await ago(recent, 'revoked_at', '1 day');
  await ago(expired, 'expires_at', '31 days');
  const n = await sessions.purgeSessions();
  assert.ok(n >= 2);
  assert.equal(await row(old), undefined);
  assert.equal(await row(expired), undefined);
  assert.ok(await row(recent));
  assert.ok(await row(live));
});

test('purgeAccess (the cron) removes login codes older than a day and sessions ended long ago, and keeps the rest', { skip }, async () => {
  const codes = await import('../../src/lib/login-codes.ts');
  const cid = await candidate();
  const expired = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  const live = await sessions.createSession({ subject: 'candidate', candidateId: cid });
  await ago(expired, 'expires_at', '31 days');
  const mk = (box, age) => raw.unsafe(`insert into login_codes (purpose, mailbox, code_hash, expires_at, created_at) values ('candidate', '${box}', 'h', (now() at time zone 'utc') - interval '${age}' + interval '10 minutes', (now() at time zone 'utc') - interval '${age}')`);
  await mk('purge-old', '2 days');
  await mk('purge-recent', '1 hour');
  const r = await codes.purgeAccess();
  assert.ok(r.sessions >= 1 && r.codes >= 1, JSON.stringify(r));
  assert.equal(await row(expired), undefined);
  assert.ok(await row(live));
  assert.equal((await raw`select count(*)::int as n from login_codes where mailbox = 'purge-old'`)[0].n, 0);
  assert.equal((await raw`select count(*)::int as n from login_codes where mailbox = 'purge-recent'`)[0].n, 1);
});
