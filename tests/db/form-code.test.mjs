// « Ton profil » proves the email with a code before the dossier exists. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import postgres from 'postgres';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';
import { addDays, todayIso } from '../../src/lib/dates.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = ''; let diag; let access; let db; let raw;
const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
let n = 10;
const fresh = () => ({ box: `fc${crypto.randomBytes(4).toString('hex')}`, ip: `198.51.100.${n++}` });
const profile = (box, extra = {}) => ({ P1: 'Awa Test', P2: 'douala', P3: '+237 612 345 678', P4: `${box}@example.org`, P6: 'étudiante', P7: '1-3', ...extra });
const sent = [];
const count = async (t) => (await raw`select count(*)::int as n from ${raw(t)}`)[0].n;
const lastCode = () => sent[sent.length - 1].code;

before(async () => {
  if (!admin) return;
  dbName = `ss_fc_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url; process.env.SESSION_SECRET = 'test-secret'; delete process.env.RESEND_API_KEY;
  db = await import('../../src/lib/db.ts');
  diag = await import('../../src/lib/diagnostic.ts');
  access = await import('../../src/lib/access.ts');
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, code }); });
  raw = postgres(url, { max: 2, onnotice: () => {} });
  await raw`delete from devfest_events`;
  await raw`insert into devfest_events (city, name, event_date) values ('douala', 'Douala', ${addDays(todayIso(), 60)}), ('yaounde', 'Yaoundé', ${addDays(todayIso(), 70)})`;
});
after(async () => {
  if (!admin) return;
  await raw?.end(); await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
});

test('a new address: the profile only asks for a code; the dossier exists once the code is typed', { skip }, async () => {
  const { box, ip } = fresh();
  const before = await count('candidates');
  const r = await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: {}, fatal: 'code_needed' });
  assert.equal(await count('candidates'), before, 'nothing is written to candidates');
  assert.equal(sent.at(-1).to, `${box}@example.org`);
  assert.equal((await diag.completeProfileWithCode(`${box}@example.org`, '000000', ip, false)).wrong, true);
  const done = await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.next, 'diag1');
  const [c] = await raw`select * from candidates where id = ${done.candidateId}`;
  assert.equal(c.name, 'Awa Test'); assert.equal(c.city, 'douala'); assert.equal(c.email, `${box}@example.org`);
  assert.ok(c.email_verified_at, 'the address is verified');
  assert.equal(await count('candidates'), before + 1);
  assert.equal((await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false)).wrong, true, 'a code is single use');
});

test('the same, after a second submission: the latest answers win and there is one dossier', { skip }, async () => {
  const { box, ip } = fresh();
  await diag.submitScreen(undefined, 'profile', profile(box, { P1: 'Premier Nom' }), 'fr', ip);
  const first = lastCode();
  await diag.submitScreen(undefined, 'profile', profile(box, { P1: 'Second Nom', P2: 'yaounde' }), 'fr', ip);
  assert.equal((await diag.completeProfileWithCode(`${box}@example.org`, first, ip, false)).wrong, true, 'the previous code no longer works');
  const done = await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false);
  assert.equal(done.ok, true);
  const rows = await raw`select name, city from candidates where lower(email) = ${box + '@example.org'}`;
  assert.deepEqual(rows.map((r) => [r.name, r.city]), [['Second Nom', 'yaounde']]);
});

test('an unfinished dossier is opened and takes the new answers, no second dossier', { skip }, async () => {
  const { box, ip } = fresh();
  const [old] = await raw`insert into candidates (name, email, city, status, current_screen) values ('Ancien Nom', ${box + '@example.org'}, 'douala', 'en_cours', 'diag2') returning id`;
  const asked = await diag.submitScreen(undefined, 'profile', profile(box, { P1: 'Nouveau Nom' }), 'fr', ip);
  assert.deepEqual(asked, { ok: false, errors: {}, fatal: 'code_needed' }, 'the answer does not say the address is known');
  const done = await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.candidateId, old.id);
  const rows = await raw`select name, current_screen from candidates where lower(email) = ${box + '@example.org'}`;
  assert.deepEqual(rows.map((r) => [r.name, r.current_screen]), [['Nouveau Nom', 'diag2']], 'updated, her place kept');
});

test('only finished dossiers: she chooses; a new one is made only when she asks', { skip }, async () => {
  const { box, ip } = fresh();
  await raw`insert into candidates (name, email, city, status, completed_at) values ('Finie', ${box + '@example.org'}, 'douala', 'termine', now() at time zone 'utc')`;
  const asked = await diag.submitScreen(undefined, 'profile', profile(box, { P2: 'yaounde' }), 'fr', ip);
  assert.deepEqual(asked, { ok: false, errors: {}, fatal: 'code_needed' }, 'no canStartNew before the code: a stranger learns nothing');
  const code = lastCode();
  assert.deepEqual(await diag.completeProfileWithCode(`${box}@example.org`, code, ip, false), { choose: true });
  assert.equal((await raw`select count(*)::int as n from candidates where lower(email) = ${box + '@example.org'}`)[0].n, 1, 'nothing created');
  const done = await diag.completeProfileWithCode(`${box}@example.org`, code, ip, true);
  assert.equal(done.ok, true, 'the same code still serves her choice: ' + JSON.stringify(done));
  const rows = await raw`select city from candidates where lower(email) = ${box + '@example.org'} order by id`;
  assert.deepEqual(rows.map((r) => r.city), ['douala', 'yaounde']);
});

test('a domain blocked by the admins is refused before any code exists', { skip }, async () => {
  const { box, ip } = fresh();
  await raw`insert into email_domain_rules (domain, kind) values ('yopmail.com', 'block') on conflict do nothing`;
  (await import('../../src/lib/email-domains.ts')).clearDomainRulesCache();
  const codes = await count('login_codes'); const mails = sent.length;
  const r = await diag.submitScreen(undefined, 'profile', profile(box, { P4: `${box}@yopmail.com` }), 'fr', ip);
  assert.equal(r.errors.P4, 'disposable_email');
  assert.equal(await count('login_codes'), codes); assert.equal(sent.length, mails);
});

test('a signed-in candidate changes her email: the code goes to the new address, nothing changes until it is typed', { skip }, async () => {
  const { box, ip } = fresh();
  const { startDossier } = await import('./start-dossier.mjs');
  const c = await startDossier(profile(box), ip);
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, code }); });
  const next = `${box}new@example.org`;
  const r = await diag.submitScreen(c, 'profile', profile(box, { P4: next, P1: 'Awa Changée' }), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: {}, fatal: 'code_needed' });
  assert.equal(sent.at(-1).to, next);
  assert.equal((await raw`select email, name from candidates where id = ${c.id}`)[0].email, `${box}@example.org`, 'unchanged');
  const done = await diag.completeProfileWithCode(next, lastCode(), ip, false, c.id);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.candidateId, c.id); assert.equal(done.change, true);
  const [row] = await raw`select email, name, email_verified_at from candidates where id = ${c.id}`;
  assert.equal(row.email, next); assert.equal(row.name, 'Awa Changée'); assert.ok(row.email_verified_at);
  assert.equal((await raw`select count(*)::int as n from candidates where id <> ${c.id} and lower(email) = ${next}`)[0].n, 0);
});

test('a save without session for another screen creates nothing and a profile save with an unchanged email just saves', { skip }, async () => {
  const { box, ip } = fresh();
  assert.equal((await diag.submitScreen(undefined, 'diag1', { D1: 'premiere', D2: 2, D3: ['trac'] }, 'fr', ip)).fatal, 'no_session');
  const { startDossier } = await import('./start-dossier.mjs');
  const c = await startDossier(profile(box), ip);
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, code }); });
  const mails = sent.length;
  const r = await diag.submitScreen(c, 'profile', profile(box, { P1: 'Awa Renommée' }), 'fr', ip);
  assert.equal(r.ok, true); assert.equal(sent.length, mails, 'no code for an unchanged address');
});

test('no code-less path: createCandidate is only reached through the code', { skip }, async () => {
  const { box, ip } = fresh();
  const before = await count('candidates');
  for (const s of [undefined]) await diag.submitScreen(s, 'profile', profile(box), 'fr', ip, true);
  assert.equal(await count('candidates'), before);
});

test('only the profile answers are stored while the code is pending', { skip }, async () => {
  const { box, ip } = fresh();
  await diag.submitScreen(undefined, 'profile', profile(box, { D6: 'A', evil: 'x'.repeat(500), P2o: 'hidden' }), 'fr', ip);
  const [row] = await raw`select payload from login_codes where used_at is null order by id desc limit 1`;
  const keys = Object.keys(row.payload.answers).sort();
  assert.deepEqual(keys, ['P1', 'P2', 'P3', 'P4', 'P6', 'P7']);
});

test('a correct code on its last try with only finished dossiers opens the latest dossier instead of a dead-end choice', { skip }, async () => {
  const { box, ip } = fresh();
  const [fin] = await raw`insert into candidates (name, email, city, status, completed_at) values ('Finie', ${box + '@example.org'}, 'douala', 'termine', now() at time zone 'utc') returning id`;
  await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip);
  const code = lastCode();
  const bad = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 4; i++) assert.equal((await diag.completeProfileWithCode(`${box}@example.org`, bad, ip, false)).wrong, true);
  const r = await diag.completeProfileWithCode(`${box}@example.org`, code, ip, false);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.candidateId, fin.id);
});

test('a sign-in code typed in the form is wrong, costs one try and still works on /acces', { skip }, async () => {
  const { box, ip } = fresh();
  await raw`insert into candidates (name, email, city, status) values ('Elle', ${box + '@example.org'}, 'douala', 'en_cours')`;
  const login = await import('../../src/lib/login-codes.ts');
  const code = await login.issueLoginCode({ purpose: 'candidate', email: `${box}@example.org` });
  assert.equal((await diag.completeProfileWithCode(`${box}@example.org`, code, ip, false)).wrong, true);
  const [row] = await raw`select attempts, used_at from login_codes where mailbox = ${box + '@example.org'} order by id desc limit 1`;
  assert.equal(row.attempts, 1); assert.equal(row.used_at, null);
  assert.equal((await access.signInCandidate(`${box}@example.org`, code, ip)).ok, true);
});

// ---- the code typed on /acces (a new tab, the form's code step lost) and the change code tied to its session -------------------
const codeRow = async (box) => (await raw`select attempts, used_at, payload from login_codes where mailbox = ${box + '@example.org'} order by id desc limit 1`)[0];

test('a pending profile code typed on /acces still creates the dossier with her answers, proven', { skip }, async () => {
  const { box, ip } = fresh();
  const before = await count('candidates');
  await diag.submitScreen(undefined, 'profile', profile(box, { P1: 'Awa Onglet', P2: 'yaounde' }), 'fr', ip);
  const r = await access.signInCandidate(`${box}@example.org`, lastCode(), ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.next, '/interet'); assert.equal(r.others, 0);
  const [c] = await raw`select * from candidates where id = ${r.candidateId}`;
  assert.equal(c.name, 'Awa Onglet'); assert.equal(c.city, 'yaounde'); assert.equal(c.email, `${box}@example.org`); assert.equal(c.current_screen, 'diag1');
  assert.ok(c.email_verified_at, 'the code proved the address');
  assert.equal(await count('candidates'), before + 1);
  assert.equal((await codeRow(box)).used_at !== null, true, 'the code is spent');
  assert.deepEqual(await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false), { wrong: true }, 'and works once');
});

test('the same on /acces with an unfinished dossier: it takes the new answers, no second dossier', { skip }, async () => {
  const { box, ip } = fresh();
  const [old] = await raw`insert into candidates (name, email, city, status, current_screen) values ('Ancien Nom', ${box + '@example.org'}, 'douala', 'en_cours', 'diag2') returning id`;
  await diag.submitScreen(undefined, 'profile', profile(box, { P1: 'Nouveau Nom' }), 'fr', ip);
  const r = await access.signInCandidate(`${box}@example.org`, lastCode(), ip);
  assert.deepEqual(r, { ok: true, candidateId: old.id, next: '/interet', others: 0 });
  const rows = await raw`select name, current_screen from candidates where lower(email) = ${box + '@example.org'}`;
  assert.deepEqual(rows.map((x) => [x.name, x.current_screen]), [['Nouveau Nom', 'diag2']]);
});

test('on /acces with only finished dossiers the code opens her latest one, as « Ouvrir mon espace » does', { skip }, async () => {
  const { box, ip } = fresh();
  const [fin] = await raw`insert into candidates (name, email, city, status, completed_at) values ('Finie', ${box + '@example.org'}, 'douala', 'termine', now() at time zone 'utc') returning id`;
  await diag.submitScreen(undefined, 'profile', profile(box, { P2: 'yaounde' }), 'fr', ip);
  assert.deepEqual(await access.signInCandidate(`${box}@example.org`, lastCode(), ip), { ok: true, candidateId: fin.id, next: '/plan', others: 0 });
  assert.equal((await raw`select count(*)::int as n from candidates where lower(email) = ${box + '@example.org'}`)[0].n, 1, 'nothing created');
});

test('an email-change code typed on /acces is refused with its own answer and stays usable on « Ton profil »', { skip }, async () => {
  const { box, ip } = fresh();
  const { startDossier } = await import('./start-dossier.mjs');
  const c = await startDossier(profile(box), ip);
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, code }); });
  const next = `${box}nv`;
  await diag.submitScreen(c, 'profile', profile(box, { P4: `${next}@example.org` }), 'fr', ip);
  const code = lastCode();
  assert.deepEqual(await access.signInCandidate(`${next}@example.org`, code, ip), { changeCode: true });
  const row = await codeRow(next);
  assert.equal(row.used_at, null, 'not consumed'); assert.ok(row.payload, 'the change still waits');
  assert.deepEqual(await access.signInCandidate(`${next}@example.org`, code === '000000' ? '111111' : '000000', ip), { wrong: true }, 'a wrong code learns nothing');
  const done = await diag.completeProfileWithCode(`${next}@example.org`, code, ip, false, c.id);
  assert.equal(done.ok, true, JSON.stringify(done)); assert.equal(done.change, true);
  assert.equal((await raw`select email from candidates where id = ${c.id}`)[0].email, `${next}@example.org`);
});

test('an email-change code is refused without the session that asked for it, and is not consumed', { skip }, async () => {
  const { box, ip } = fresh();
  const { startDossier } = await import('./start-dossier.mjs');
  const c = await startDossier(profile(box), ip);
  const intruder = await startDossier(profile(`${box}x`), ip);
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, code }); });
  const next = `${box}nv`;
  await diag.submitScreen(c, 'profile', profile(box, { P4: `${next}@example.org` }), 'fr', ip);
  const code = lastCode();
  assert.deepEqual(await diag.completeProfileWithCode(`${next}@example.org`, code, ip, false), { wrong: true }, 'no session');
  assert.deepEqual(await diag.completeProfileWithCode(`${next}@example.org`, code, ip, false, intruder.id), { wrong: true }, 'another dossier\'s session');
  const row = await codeRow(next);
  assert.equal(row.used_at, null, 'not consumed'); assert.ok(row.payload);
  assert.equal((await raw`select email from candidates where id = ${c.id}`)[0].email, `${box}@example.org`, 'unchanged');
  assert.equal((await diag.completeProfileWithCode(`${next}@example.org`, code, ip, false, c.id)).ok, true, 'her own session still can');
});
