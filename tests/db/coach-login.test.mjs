// Coach sign-in by email and code against a real Postgres: what is issued, what opens a session, what is refused. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import postgres from 'postgres';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = '';
let auth;
let sessions;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_coach_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  auth = await import('../../src/lib/auth.ts');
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

let n = 0;
const ip = () => `203.0.113.${100 + (n++ % 100)}`;
// a team member with the coach role: signing in needs a role (team_roles)
const coach = async (email, active = 1) => {
  const { id } = (await raw.unsafe(`insert into coaches (name, email, active) values ('Coach', '${email}', ${active}) returning id`))[0];
  await raw.unsafe(`insert into team_roles (coach_id, role) values (${id}, 'coach')`);
  return id;
};
const codesFor = (email) => raw.unsafe(`select * from login_codes where purpose='coach' and mailbox='${email}'`);

test('requestLogin for a coach sends a code (no link); the right code opens a coach session and marks the email verified', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  const id = await coach('c1@example.org');
  assert.deepEqual(await auth.requestLogin('C1@Example.org', ip()), {});
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /^\d{6}$/);
  assert.equal(sent[0].to, 'c1@example.org');
  const r = await auth.signInCoach('c1@example.org', sent[0].code, ip());
  assert.deepEqual(r, { ok: true, coachId: id });
  assert.ok((await raw.unsafe(`select email_verified_at from coaches where id=${id}`))[0].email_verified_at, 'email_verified_at set');
  const key = await sessions.createSession({ subject: 'coach', coachId: id });
  const row = (await raw.unsafe(`select subject, mailbox_proven from sessions where coach_id=${id}`))[0];
  assert.equal(row.subject, 'coach');
  assert.equal(row.mailbox_proven, false);
  assert.equal((await sessions.readSession(key)).coachId, id);
  assert.deepEqual(await auth.signInCoach('c1@example.org', sent[0].code, ip()), { wrong: true }, 'a code works once');
});

test('an unknown email gets the same answer as a coach and no login_codes row; signing in with it is wrong', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  await coach('c2@example.org');
  const known = await auth.requestLogin('c2@example.org', ip());
  const unknown = await auth.requestLogin('nobody@example.org', ip());
  assert.deepEqual(unknown, known);
  assert.equal(sent.length, 1);
  assert.equal((await codesFor('nobody@example.org')).length, 0);
  assert.deepEqual(await auth.signInCoach('nobody@example.org', '123456', ip()), { wrong: true });
});

test('an inactive coach gets no code, and a code issued before deactivation is refused with the same wrong', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  const id = await coach('c3@example.org');
  await auth.requestLogin('c3@example.org', ip());
  assert.equal(sent.length, 1);
  await raw.unsafe(`update coaches set active=0 where id=${id}`);
  assert.deepEqual(await auth.signInCoach('c3@example.org', sent[0].code, ip()), { wrong: true });
  const wrong = await auth.signInCoach('c3@example.org', '000000', ip());
  assert.deepEqual(wrong, { wrong: true });
  await auth.requestLogin('c3@example.org', ip());
  assert.equal(sent.length, 1, 'no code for an inactive coach');
  assert.equal((await raw.unsafe(`select email_verified_at from coaches where id=${id}`))[0].email_verified_at, null);
});

test('revoking a coach\'s sessions (what deactivation does) signs them out at once', { skip }, async () => {
  const id = await coach('c4@example.org');
  const a = await sessions.createSession({ subject: 'coach', coachId: id });
  const b = await sessions.createSession({ subject: 'coach', coachId: id });
  assert.ok(await sessions.readSession(a));
  await sessions.revokeCoachSessions(id);
  assert.equal(await sessions.readSession(a), null);
  assert.equal(await sessions.readSession(b), null);
  const src = readFileSync('src/app/admin/actions.ts', 'utf8');
  const toggle = src.slice(src.indexOf('export async function toggleCoachAction'), src.indexOf('export async function setRolesAction'));
  assert.ok(toggle.includes('setActive('), 'toggleCoachAction goes through setActive');
  const team = readFileSync('src/lib/team.ts', 'utf8');
  assert.ok(team.slice(team.indexOf('export async function setActive')).includes('revokeCoachSessions'), 'setActive revokes on deactivation');
});

test('first start: ADMIN_EMAIL creates the first coach when none exists', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  await raw.unsafe('delete from sessions; delete from coaches');
  process.env.ADMIN_EMAIL = 'Boss@Example.org';
  try {
    await auth.requestLogin('boss@example.org', ip());
    assert.equal(sent.length, 1);
    assert.equal((await raw.unsafe(`select count(*)::int n from coaches`))[0].n, 1);
  } finally { delete process.env.ADMIN_EMAIL; }
});

test('the 21st code try from one address is limited', { skip }, async () => {
  const same = '198.51.100.77';
  // a different mailbox every time: the per-mailbox ceiling on wrong codes must not be what answers here
  for (let i = 0; i < 20; i++) assert.deepEqual(await auth.signInCoach(`x${i}@example.org`, '000000', same), { wrong: true });
  const r = await auth.signInCoach('x20@example.org', '000000', same);
  assert.ok(r.retryAfterSec > 0);
});

test('a coach mailbox takes ten wrong codes an hour from any number of addresses; then even the right code waits', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  const id = await coach('c-ceiling@example.org');
  for (let i = 0; i < 10; i++) assert.deepEqual(await auth.signInCoach('c-ceiling@example.org', '000000', `192.0.2.${150 + i}`), { wrong: true });
  await auth.requestLogin('c-ceiling@example.org', ip());
  const r = await auth.signInCoach('c-ceiling@example.org', sent.at(-1).code, '192.0.2.170');
  assert.ok(r.retryAfterSec > 0, JSON.stringify(r));
  assert.equal((await raw.unsafe(`select count(*)::int as n from sessions where coach_id=${id}`))[0].n, 0);
});

test('the invitation names the sign-in page and carries no link token', { skip }, async () => {
  const mail = await import('../../src/lib/mail.ts');
  const m = mail.coachInvite('Awa', 'Valentine', 'https://x.test/admin/login');
  assert.ok(m.text.replace(/[\s\u00a0\u202f]+/g, ' ').includes('Connecte-toi sur https://x.test/admin/login avec cette adresse email : tu recevras un code.'));
  assert.ok(!/token=|verify/.test(m.text + m.html));
});
