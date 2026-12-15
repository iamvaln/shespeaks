// Who has which role (team_roles) against a real Postgres: the migration backfill, the last-active-admin rule, unassigning on the loss
// of the coach role or on deactivation, and sign-in needing a role. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
const created = [];
let auth;
let team;
let sessions;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
const NODE = ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs'];
const cli = (url, args, env = {}) => spawnSync('node', [...NODE, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url, ...env } });
async function freshDb() {
  const name = `ss_team_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${name}`);
  created.push(name);
  return urlFor(name);
}

before(async () => {
  if (!admin) return;
  const url = await freshDb();
  const r = cli(url, ['migrate']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  auth = await import('../../src/lib/auth.ts');
  team = await import('../../src/lib/team.ts');
  sessions = await import('../../src/lib/sessions.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  for (const n of created) await admin.unsafe(`drop database if exists ${n} with (force)`);
  await admin.end();
});

let n = 0;
const ip = () => `203.0.113.${100 + (n++ % 100)}`;
const uniq = () => crypto.randomBytes(4).toString('hex');
/** A team member with the given roles (none by default). */
async function member(roles = [], { active = 1, name = 'Membre' } = {}) {
  const [{ id }] = await raw`insert into coaches (name, email, active) values (${name}, ${`m${uniq()}@example.org`}, ${active}) returning id`;
  for (const r of roles) await raw`insert into team_roles (coach_id, role) values (${id}, ${r})`;
  return id;
}
const rolesIn = async (id) => (await raw`select role from team_roles where coach_id=${id} order by role`).map((r) => r.role);
const activeAdmins = async () => (await raw`select count(*)::int as n from team_roles r join coaches c on c.id=r.coach_id where r.role='admin' and c.active=1`)[0].n;
/** Every member already there stops counting as an active admin: the test decides who the active admins are. */
const onlyTheseAdmins = () => raw`update coaches set active=0`;
const candidateFor = async (coachId) => (await raw`insert into candidates (name, email, coach_id) values ('Cand', ${`c${uniq()}@example.org`}, ${coachId}) returning id`)[0].id;
const coachOf = async (candidateId) => (await raw`select coach_id from candidates where id=${candidateId}`)[0].coach_id;

// first in the file: it needs a database with nobody in it
test('first start grants admin and coach', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  assert.equal((await raw`select count(*)::int as n from coaches`)[0].n, 0, 'the database starts empty');
  process.env.ADMIN_EMAIL = 'Boss@Example.org';
  try {
    assert.deepEqual(await auth.requestLogin('boss@example.org', ip()), {});
  } finally { delete process.env.ADMIN_EMAIL; }
  assert.equal(sent.length, 1, 'the first person gets a code');
  const [{ id }] = await raw`select id from coaches where email='boss@example.org'`;
  assert.deepEqual(await team.rolesOf(id), ['admin', 'coach']);
  assert.deepEqual((await raw`select granted_by from team_roles where coach_id=${id}`).map((r) => r.granted_by), [null, null]);
});

test('migration backfill: an active member gets admin and coach, an inactive one coach only', { skip }, async () => {
  const url = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-team-'));
  const files = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
  for (const f of files.filter((f) => f < '0026')) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  let r = cli(url, ['migrate'], { MIGRATIONS_DIR: dir });
  assert.equal(r.status, 0, r.stdout + r.stderr); // the database as it was before 0026
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [{ id: on }] = await s`insert into coaches (name, email, active) values ('Active', 'on@example.org', 1) returning id`;
    const [{ id: off }] = await s`insert into coaches (name, email, active) values ('Inactive', 'off@example.org', 0) returning id`;
    fs.copyFileSync('supabase/migrations/0026_team_roles.sql', path.join(dir, '0026_team_roles.sql'));
    r = cli(url, ['migrate'], { MIGRATIONS_DIR: dir });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const rows = await s`select coach_id, role, granted_by from team_roles order by coach_id, role`;
    assert.deepEqual(rows.map((x) => ({ ...x })), [
      { coach_id: on, role: 'admin', granted_by: null },
      { coach_id: on, role: 'coach', granted_by: null },
      { coach_id: off, role: 'coach', granted_by: null },
    ]);
  } finally { await s.end(); }
});

test('seed: the first person created from ADMIN_EMAIL gets admin and coach', { skip }, async () => {
  const url = await freshDb();
  const r = cli(url, ['setup'], { ADMIN_EMAIL: 'Seed@Example.com', ADMIN_NAME: 'Seed' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await s`select r.role from team_roles r join coaches c on c.id=r.coach_id where c.email='seed@example.com' order by r.role`;
    assert.deepEqual(rows.map((x) => x.role), ['admin', 'coach']);
  } finally { await s.end(); }
});

test('setRoles refuses to remove the last active admin', { skip }, async () => {
  await onlyTheseAdmins();
  const a = await member(['admin', 'coach']);
  const r = await team.setRoles(a, a, ['coach']);
  assert.deepEqual(r, { ok: false, msg: 'Il faut au moins un admin actif.' });
  assert.deepEqual(await rolesIn(a), ['admin', 'coach'], 'nothing changed');
});

test('setRoles refuses an active member with no role; an inactive member may be left with none', { skip }, async () => {
  const a = await member(['admin']);
  const b = await member(['coach']);
  assert.deepEqual(await team.setRoles(a, b, []), { ok: false, msg: 'Une personne active a au moins un rôle : désactive-la plutôt.' });
  assert.deepEqual(await rolesIn(b), ['coach']);
  assert.deepEqual(await team.setRoles(a, b, ['nope', 'superuser']), { ok: false, msg: 'Une personne active a au moins un rôle : désactive-la plutôt.' }, 'unknown roles are ignored');
  const off = await member(['coach'], { active: 0 });
  assert.deepEqual(await team.setRoles(a, off, []), { ok: true });
  assert.deepEqual(await rolesIn(off), []);
});

test('two admins removing each other\'s admin role at once leave one admin', { skip }, async () => {
  for (let i = 0; i < 5; i++) {
    await onlyTheseAdmins();
    const a = await member(['admin', 'coach']);
    const b = await member(['admin', 'coach']);
    const results = await Promise.all([team.setRoles(a, b, ['coach']), team.setRoles(b, a, ['coach'])]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    assert.deepEqual(results.find((r) => !r.ok), { ok: false, msg: 'Il faut au moins un admin actif.' });
    assert.equal(await activeAdmins(), 1);
  }
});

test('losing the coach role unassigns her candidates', { skip }, async () => {
  const a = await member(['admin']);
  const b = await member(['coach']);
  const other = await member(['coach']);
  const c1 = await candidateFor(b);
  const c2 = await candidateFor(b);
  const kept = await candidateFor(other);
  assert.deepEqual(await team.setRoles(a, b, ['admin']), { ok: true });
  assert.equal(await coachOf(c1), null);
  assert.equal(await coachOf(c2), null);
  assert.equal(await coachOf(kept), other, 'another coach keeps hers');
  assert.deepEqual(await rolesIn(b), ['admin']);
});

test('a refused setRoles leaves the candidates assigned', { skip }, async () => {
  await onlyTheseAdmins();
  const a = await member(['admin', 'coach']);
  const c = await candidateFor(a);
  assert.equal((await team.setRoles(a, a, [])).ok, false);
  assert.equal(await coachOf(c), a);
});

test('setRoles and setActive refuse to run inside another transaction, which could not undo a refused change', { skip }, async () => {
  const db = await import('../../src/lib/db.ts');
  await onlyTheseAdmins();
  const a = await member(['admin', 'coach']);
  const b = await member(['coach']);
  await assert.rejects(() => db.tx(async () => team.setRoles(a, a, ['coach'])), /setRoles must not run inside another transaction/);
  await assert.rejects(() => db.tx(async () => team.setActive(b, a, false)), /setActive must not run inside another transaction/);
  assert.deepEqual(await rolesIn(a), ['admin', 'coach'], 'the admin row is still there');
  assert.equal((await raw`select active from coaches where id=${a}`)[0].active, 1);
  assert.equal(await activeAdmins(), 1);
});

test('granted_by: setRoles records who gave the role added', { skip }, async () => {
  const a = await member(['admin']);
  const b = await member(['coach']);
  assert.deepEqual(await team.setRoles(a, b, ['coach', 'admin']), { ok: true });
  const rows = await raw`select role, granted_by from team_roles where coach_id=${b} order by role`;
  assert.deepEqual(rows.map((x) => ({ ...x })), [{ role: 'admin', granted_by: a }, { role: 'coach', granted_by: null }], 'a role kept is left as it was');
});

test('setActive(false): refuses oneself, refuses the last active admin, otherwise deactivates, unassigns and signs out', { skip }, async () => {
  await onlyTheseAdmins();
  const a = await member(['admin', 'coach']);
  assert.deepEqual(await team.setActive(a, a, false), { ok: false, msg: 'Tu ne peux pas désactiver ton propre accès' });
  // a is the only active admin; another member acts (who may act is checked by the caller, the rule holds whoever acts)
  const x = await member(['coach']);
  assert.deepEqual(await team.setActive(x, a, false), { ok: false, msg: 'Il faut au moins un admin actif.' });
  assert.equal((await raw`select active from coaches where id=${a}`)[0].active, 1, 'still active');

  const c = await member(['coach']);
  const cand = await candidateFor(c);
  const key = await sessions.createSession({ subject: 'coach', coachId: c });
  assert.ok(await sessions.readSession(key));
  assert.deepEqual(await team.setActive(a, c, false), { ok: true });
  assert.equal((await raw`select active from coaches where id=${c}`)[0].active, 0);
  assert.equal(await coachOf(cand), null);
  assert.equal((await raw`select count(*)::int as n from sessions where coach_id=${c} and revoked_at is null`)[0].n, 0);
  assert.equal(await sessions.readSession(key), null);

  assert.deepEqual(await team.setActive(a, c, true), { ok: true }, 'reactivation is not restricted');
  assert.equal((await raw`select active from coaches where id=${c}`)[0].active, 1);
});

test('requestLogin sends no code to an active member without a role; signInCoach refuses a code issued before the roles were removed', { skip }, async () => {
  const sent = [];
  auth.setCoachCodeSender(async (to, code) => { sent.push({ to, code }); });
  const none = await member([]);
  const [{ email: noneEmail }] = await raw`select email from coaches where id=${none}`;
  const unknown = await auth.requestLogin('nobody-here@example.org', ip());
  assert.deepEqual(await auth.requestLogin(noneEmail, ip()), unknown);
  assert.deepEqual(unknown, {});
  assert.equal(sent.length, 0, 'no code');
  assert.equal((await raw`select count(*)::int as n from login_codes where mailbox=${noneEmail}`)[0].n, 0, 'no trace');

  const b = await member(['coach']);
  const [{ email }] = await raw`select email from coaches where id=${b}`;
  await auth.requestLogin(email, ip());
  assert.equal(sent.length, 1, 'a member with a role gets a code');
  await raw`delete from team_roles where coach_id=${b}`;
  assert.deepEqual(await auth.signInCoach(email, sent[0].code, ip()), { wrong: true });
});

test('assignableCoaches lists the active members with the coach role, by name; teamList gives roles and candidate counts', { skip }, async () => {
  await raw`delete from team_roles where role='coach'`;
  const zoe = await member(['coach'], { name: 'Zoé' });
  const ama = await member(['admin', 'coach'], { name: 'Ama' });
  await member(['admin'], { name: 'Bea' });
  await member(['coach'], { name: 'Cleo', active: 0 });
  assert.deepEqual((await team.assignableCoaches()).map((c) => c.id), [ama, zoe]);

  await candidateFor(zoe);
  await candidateFor(zoe);
  const list = await team.teamList();
  const z = list.find((c) => c.id === zoe);
  assert.deepEqual(z.roles, ['coach']);
  assert.equal(z.candidate_count, 2);
  assert.deepEqual(list.find((c) => c.id === ama).roles, ['admin', 'coach']);
  const none = await member([]);
  assert.deepEqual((await team.teamList()).find((c) => c.id === none).roles, [], 'a member without a role is listed with none');
});
