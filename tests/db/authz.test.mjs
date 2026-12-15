// The single permission check (authz.ts) against a real Postgres: who is a member, what each role may do and on which candidates, and
// what pages and actions answer to a refusal. Signs members in through the test bench (next-stub.mjs). Run: npm run test:db
import { test, before, after, beforeEach } from 'node:test';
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
let authz;
let sessions;
let COACH_COOKIE;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_authz_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  authz = await import('../../src/lib/authz.ts');
  sessions = await import('../../src/lib/sessions.ts');
  ({ COACH_COOKIE } = await import('../../src/lib/session-cookies.ts'));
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
beforeEach(() => { globalThis.__ssCookies = {}; });

let n = 0;
const member = async (roles) => {
  const { id } = (await raw.unsafe(`insert into coaches (name, email) values ('M', 'm${n++}-${crypto.randomBytes(3).toString('hex')}@example.org') returning id`))[0];
  for (const role of roles) await raw.unsafe(`insert into team_roles (coach_id, role) values (${id}, '${role}')`);
  return id;
};
const candidate = async (coachId) => (await raw.unsafe(`insert into candidates (locale, coach_id) values ('fr', ${coachId ?? 'null'}) returning id`))[0].id;
const signIn = async (coachId) => { globalThis.__ssCookies[COACH_COOKIE] = await sessions.createSession({ subject: 'coach', coachId }); };

test('no cookie: no member, and an action is sent to the login page', { skip }, async () => {
  assert.equal(await authz.currentMember(), null);
  await assert.rejects(authz.gate('candidates.view'), { message: 'redirect /admin/login' });
  await assert.rejects(authz.gateCandidate('candidates.view', 1), { message: 'redirect /admin/login' });
  await assert.rejects(authz.pageGate('candidates.view'), { message: 'redirect /admin/login' });
  await assert.rejects(authz.pageGateCandidate('candidates.view', 1), { message: 'redirect /admin/login' });
});

test('a coach alone reaches only her own candidates, and none of the admin permissions', { skip }, async () => {
  const cId = await member(['coach']);
  const otherId = await member(['coach']);
  const own = await candidate(cId);
  const other = await candidate(otherId);
  const none = await candidate(null);
  await signIn(cId);
  const C = await authz.currentMember();
  assert.equal(C.id, cId);
  assert.deepEqual(C.roles, ['coach']);

  assert.equal(await authz.canCandidate(C, 'candidates.follow', own), true);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', other), false);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', none), false);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', 999999), false);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', -1), false);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', 0), false);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', 1.5), false);
  assert.equal(await authz.canCandidate(C, 'candidates.follow', 2 ** 31), false);
  assert.equal(await authz.canCandidate(C, 'candidates.delete', own), false); // admin only: no reach at all

  assert.equal(authz.can(C, 'candidates.view'), true);
  assert.equal(authz.can(C, 'emails.view'), false);
  assert.equal(await authz.gate('emails.view'), null);
  assert.equal((await authz.gate('candidates.view')).id, cId);
  assert.equal(await authz.gateCandidate('candidates.view', other), null);
  assert.equal(await authz.gateCandidate('candidates.view', 1.5), null);
  assert.equal((await authz.gateCandidate('candidates.view', own)).id, cId);
  await assert.rejects(authz.pageGate('emails.view'), { message: 'NEXT_NOT_FOUND' });
  await assert.rejects(authz.pageGateCandidate('candidates.view', other), { message: 'NEXT_NOT_FOUND' });
  await assert.rejects(authz.pageGateCandidate('candidates.view', -1), { message: 'NEXT_NOT_FOUND' });
  await assert.rejects(authz.pageGateCandidate('candidates.view', 2 ** 31), { message: 'NEXT_NOT_FOUND' });
  assert.equal((await authz.pageGate('candidates.view')).id, cId);
  assert.equal((await authz.pageGateCandidate('candidates.view', own)).id, cId);

  const scope = authz.scopeOf(C, 'candidates.view');
  assert.deepEqual(scope, { kind: 'own', coachId: cId });
  assert.equal(authz.scopeWhere(scope), `c.coach_id = ${cId}`);
  assert.equal(authz.scopeWhere(scope, 'x'), `x.coach_id = ${cId}`);
  assert.equal(authz.scopeOf(C, 'emails.view'), null);
});

test('an admin and coach reaches every candidate, admin-only permissions included', { skip }, async () => {
  const aId = await member(['admin', 'coach']);
  const otherId = await member(['coach']);
  const other = await candidate(otherId);
  const none = await candidate(null);
  await signIn(aId);
  const A = await authz.currentMember();
  assert.deepEqual(A.roles, ['admin', 'coach']);
  assert.equal(await authz.canCandidate(A, 'candidates.delete', other), true);
  assert.equal(await authz.canCandidate(A, 'candidates.follow', none), true);
  assert.equal(await authz.canCandidate(A, 'candidates.delete', 999999), false); // a missing candidate stays refused
  assert.equal(await authz.canCandidate(A, 'candidates.delete', -1), false);
  assert.equal(authz.can(A, 'emails.view'), true);
  assert.deepEqual(authz.scopeOf(A, 'candidates.view'), { kind: 'all' });
  assert.equal(authz.scopeWhere({ kind: 'all' }), 'TRUE');
  assert.equal((await authz.pageGate('emails.view')).id, aId);
});

test('scopeWhere refuses a coach id that is not a positive integer', { skip }, () => {
  assert.throws(() => authz.scopeWhere({ kind: 'own', coachId: 1.5 }));
  assert.throws(() => authz.scopeWhere({ kind: 'own', coachId: 0 }));
  assert.throws(() => authz.scopeWhere({ kind: 'own', coachId: -3 }));
  assert.throws(() => authz.scopeWhere({ kind: 'own', coachId: '1 OR TRUE' }));
});

test('roles removed or member deactivated while the session is open: no member at the next call', { skip }, async () => {
  const id = await member(['coach']);
  await signIn(id);
  assert.equal((await authz.currentMember()).id, id);
  await raw.unsafe(`delete from team_roles where coach_id = ${id}`);
  assert.equal(await authz.currentMember(), null);
  await assert.rejects(authz.gate('candidates.view'), { message: 'redirect /admin/login' });

  const id2 = await member(['admin']);
  await signIn(id2);
  assert.equal((await authz.currentMember()).id, id2);
  await raw.unsafe(`update coaches set active = 0 where id = ${id2}`);
  assert.equal(await authz.currentMember(), null);
});

test('a candidate session is not a member', { skip }, async () => {
  const cand = await candidate(null);
  globalThis.__ssCookies[COACH_COOKIE] = await sessions.createSession({ subject: 'candidate', candidateId: cand });
  assert.equal(await authz.currentMember(), null);
});
