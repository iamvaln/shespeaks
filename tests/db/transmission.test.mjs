// The transmission questions (IWD « Lift as you Climb »): the per-event switch, the form flow, the « marraine » answer in the admin.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import postgres from 'postgres';
import './next-stub.mjs';
import { startDossier } from './start-dossier.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';
import { addDays, todayIso } from '../../src/lib/dates.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = ''; let data; let diag; let db; let raw; let adminData;
const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
const day = (n) => addDays(todayIso(), n);
const who = async (token) => (await raw`select * from candidates where token = ${token}`)[0];
let ip = 60;
const fresh = () => ({ box: `tr${crypto.randomBytes(4).toString('hex')}`, ip: `198.51.100.${ip++}` });
const profile = (box, city) => ({ P1: 'Awa Test', P2: city, P3: '+237 612 345 678', P4: `${box}@example.org`, P6: 'étudiante', P7: '1-3' });
const DIAG1 = { D1: 'premiere', D2: 2, D3: ['trac'] };
const DIAG2 = { D4: 'atelier', P5: 'fr', D5: '1-2', D6: 'A', T5: 'oui' };
const TRANS = { T1: ['mentorat'], T2: 'Une amie, sur Git, en pair programming', T3: 'Git en une heure', T4: ['atelier'] };
/** A candidate on `city` who has sent the profile, diag1 and diag2; returns her token, id and the answer to diag2. */
async function upToDiag2(city) {
  const { box, ip: from } = fresh();
  const p = await startDossier(profile(box, city), from);
  assert.equal((await diag.submitScreen(await who(p.token), 'diag1', DIAG1, 'fr')).ok, true);
  const d = await diag.submitScreen(await who(p.token), 'diag2', DIAG2, 'fr');
  assert.equal(d.ok, true, JSON.stringify(d));
  const [{ id }] = await raw`select id from candidates where token = ${p.token}`;
  return { token: p.token, id, box, after: d };
}
const codes = async (id) => (await raw`select code from answers where candidate_id = ${id} order by code`).map((r) => r.code);

before(async () => {
  if (!admin) return;
  dbName = `ss_tr_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url; process.env.SESSION_SECRET = 'test-secret'; delete process.env.RESEND_API_KEY;
  db = await import('../../src/lib/db.ts');
  data = await import('../../src/lib/data.ts');
  diag = await import('../../src/lib/diagnostic.ts');
  adminData = await import('../../src/lib/admin-data.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
  await raw`delete from devfest_events`;
  await raw`insert into devfest_events (city, name, event_date, ask_transmission) values ('iwd', 'IWD', ${day(60)}, 1), ('devfest', 'DevFest', ${day(60)}, 0)`;
});
after(async () => {
  if (!admin) return;
  await raw?.end(); await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
});

test('refs list the events that ask the transmission questions', { skip }, async () => {
  assert.deepEqual((await data.getRefs()).transmission, ['iwd']);
  assert.deepEqual((await data.getFormRefs()).transmission, ['iwd']);
});

test('an event with the switch: diag2 leads to the transmission screen, then to the branch', { skip }, async () => {
  const c = await upToDiag2('iwd');
  assert.equal(c.after.next, 'transmission');
  const t = await diag.submitScreen(await who(c.token), 'transmission', TRANS, 'fr');
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.equal(t.next, 'a1');
  for (const x of ['T1', 'T2', 'T3', 'T4', 'T5']) assert.ok((await codes(c.id)).includes(x), x);
});

test('an event without the switch: diag2 leads straight to the branch; the transmission screen is refused', { skip }, async () => {
  const c = await upToDiag2('devfest');
  assert.equal(c.after.next, 'a1');
  const t = await diag.submitScreen(await who(c.token), 'transmission', TRANS, 'fr');
  assert.equal(t.ok, false);
  assert.equal(t.fatal, 'wrong_branch');
  assert.ok(!(await codes(c.id)).includes('T1'));
});

test('moving to an event without the switch erases T1–T4; unchecking the switch keeps them', { skip }, async () => {
  const a = await upToDiag2('iwd');
  assert.equal((await diag.submitScreen(await who(a.token), 'transmission', TRANS, 'fr')).ok, true);
  assert.equal((await diag.submitScreen(await who(a.token), 'profile', profile(a.box, 'devfest'), 'fr')).ok, true);
  const left = await codes(a.id);
  for (const x of ['T1', 'T2', 'T3', 'T4']) assert.ok(!left.includes(x), `${x} erased`);
  assert.ok(left.includes('T5'), 'the « marraine » answer stays: it is asked for every event');

  const b = await upToDiag2('iwd');
  assert.equal((await diag.submitScreen(await who(b.token), 'transmission', TRANS, 'fr')).ok, true);
  await raw`update devfest_events set ask_transmission = 0 where city = 'iwd'`;
  try {
    assert.equal((await diag.submitScreen(await who(b.token), 'profile', profile(b.box, 'iwd'), 'fr')).ok, true);
    for (const x of ['T1', 'T2', 'T3', 'T4']) assert.ok((await codes(b.id)).includes(x), `${x} kept`);
  } finally { await raw`update devfest_events set ask_transmission = 1 where city = 'iwd'`; }
});

test('a pointer left on the transmission screen after the switch is turned off resumes on a valid screen', { skip }, async () => {
  const c = await upToDiag2('iwd');
  const [row] = await raw`select current_screen from candidates where id = ${c.id}`;
  assert.equal(row.current_screen, 'transmission');
  await raw`update devfest_events set ask_transmission = 0 where city = 'iwd'`;
  try {
    const cand = await data.getCandidate(c.id);
    assert.equal((await diag.wizardState(cand)).candidate.current, 'a1', 'the screen after it, none skipped');
    const r = await diag.submitScreen(await who(c.token), 'a1', { A2: ['web'] }, 'fr');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.next, 'a2');
  } finally { await raw`update devfest_events set ask_transmission = 1 where city = 'iwd'`; }
});

test('the admin list knows her « marraine » answer and whether her event asks the transmission questions', { skip }, async () => {
  const yes = await upToDiag2('iwd');
  const old = await upToDiag2('devfest');
  await raw`delete from answers where candidate_id = ${old.id} and code = 'T5'`; // a dossier from before the question
  const rows = await adminData.candidateRows();
  const y = rows.find((r) => r.id === yes.id);
  const o = rows.find((r) => r.id === old.id);
  assert.equal(y.mentor, 'oui');
  assert.equal(y.asks_transmission, true);
  assert.equal(o.mentor, null);
  assert.equal(o.asks_transmission, false);
});

test('the transmission screen sent before diag2 is refused: it never finishes a form without a branch', { skip }, async () => {
  const { box, ip: from } = fresh();
  const p = await startDossier(profile(box, 'iwd'), from);
  const t = await diag.submitScreen(await who(p.token), 'transmission', TRANS, 'fr');
  assert.equal(t.ok, false, JSON.stringify(t));
  assert.equal(t.fatal, 'wrong_branch');
  const [row] = await raw`select completed_at, status from candidates where token = ${p.token}`;
  assert.equal(row.completed_at, null);
  assert.equal(row.status, 'en_cours');
});

test('moving past diag2 to an event with the switch sends her back to the transmission screen', { skip }, async () => {
  const c = await upToDiag2('devfest');
  assert.equal((await diag.submitScreen(await who(c.token), 'a1', { A2: ['web'] }, 'fr')).ok, true);
  assert.equal((await raw`select current_screen from candidates where id = ${c.id}`)[0].current_screen, 'a2');
  assert.equal((await diag.submitScreen(await who(c.token), 'profile', profile(c.box, 'iwd'), 'fr')).ok, true);
  assert.equal((await diag.wizardState(await data.getCandidate(c.id))).candidate.current, 'transmission', 'she resumes where the new questions are');
});
