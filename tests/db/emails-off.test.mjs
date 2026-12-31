// « Ne plus recevoir ces emails » against a real Postgres: the link, the mailbox's button, and every pass that must respect the refusal.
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
let raw, db, off, route, reminders, calendar, greetings, actions, sessions, COACH_COOKIE;

const urlFor = (name) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${name}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_off_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  process.env.SESSION_SECRET = 'test-secret';
  process.env.APP_URL = 'https://shespeaks.test';
  delete process.env.RESEND_API_KEY;
  db = await import('../../src/lib/db.ts');
  off = await import('../../src/lib/emails-off.ts');
  route = await import('../../src/app/api/desabonnement/route.ts');
  reminders = await import('../../src/lib/reminders.ts');
  calendar = await import('../../src/lib/calendar-reminders.ts');
  greetings = await import('../../src/lib/greetings.ts');
  actions = await import('../../src/app/admin/actions.ts');
  sessions = await import('../../src/lib/sessions.ts');
  ({ COACH_COOKIE } = await import('../../src/lib/session-cookies.ts'));
  raw = postgres(url, { max: 2, onnotice: () => {} });
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});
beforeEach(async () => {
  if (!admin) return;
  globalThis.__ssCookies = {};
  await raw`delete from calendar_reminders`; await raw`delete from email_log`; await raw`delete from proposals`; await raw`delete from candidates`;
});

const candidate = async (email, extra = {}) => (await raw`insert into candidates ${raw({ name: 'Awa', email, branch: 'A', status: 'en_cours', current_screen: 'a2', locale: 'fr', last_activity_at: '2026-01-01', ...extra })} returning id`)[0].id;
const since = async (id) => (await raw`select emails_off_at from candidates where id=${id}`)[0].emails_off_at;
const kinds = async () => (await raw`select kind, candidate_id from email_log order by id`).map((r) => `${r.kind} ${r.candidate_id}`);
const { NextRequest } = await import('next/server.js');
const post = (path, body) => route.POST(new NextRequest(`https://shespeaks.test/api/desabonnement${path}`, { method: 'POST', body: new URLSearchParams(body), headers: { 'content-type': 'application/x-www-form-urlencoded' } }));

test('the mailbox button records the refusal for every dossier on the mailbox, once, and nothing with a wrong token', { skip }, async () => {
  const id = await candidate('awa.k@gmail.com');
  const twin = await candidate('awak+2@gmail.com');
  const other = await candidate('autre@example.org');
  const token = off.stopToken({ id, email: 'awa.k@gmail.com' });
  const click = { 'List-Unsubscribe': 'One-Click' };
  for (const bad of ['', '?d=', '?d=apercu.x', `?d=${other}.${token.split('.')[1]}`, `?d=${token.slice(0, -1)}`, `?d=999999.${token.split('.')[1]}`]) assert.equal((await post(bad, click)).status, 400, bad);
  assert.deepEqual([await since(id), await since(twin), await since(other)], [null, null, null]);
  assert.equal((await route.GET(new NextRequest(`https://shespeaks.test/api/desabonnement?d=${token}`))).headers.get('location'), `https://shespeaks.test/desabonnement?d=${token}`);
  assert.equal(await since(id), null, 'opening the address changes nothing');
  assert.equal((await post(`?d=${token}`, click)).status, 200);
  const first = await since(id);
  assert.ok(first && (await since(twin)) && !(await since(other)));
  assert.equal((await post(`?d=${token}`, click)).status, 200);
  assert.deepEqual(await since(id), first, 'the first date is kept');
  const later = await candidate('a.w.a.k@gmail.com'); // a dossier started after the refusal
  assert.ok(await off.emailsOffSince({ id: later, email: 'a.w.a.k@gmail.com' }));
  assert.equal((await off.emailsOff())({ id: later, email: 'a.w.a.k@gmail.com' }), true);
});

test('the page form refuses, takes it back, and returns to the page; a corrected address ends the old links', { skip }, async () => {
  const id = await candidate('faute@example.org');
  const d = off.stopToken({ id, email: 'faute@example.org' });
  const r = await post('', { d, lang: 'en', choix: 'arreter' });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), `https://shespeaks.test/desabonnement?d=${d}&lang=en`);
  assert.ok(await since(id));
  await post('', { d, lang: 'en', choix: 'reprendre' });
  assert.equal(await since(id), null);
  await raw`update candidates set email='juste@example.org' where id=${id}`;
  assert.equal((await post('', { d, choix: 'arreter' })).status, 303);
  assert.equal(await since(id), null);
});

test('no reminder and no wishes reach her once she refuses; the others still get theirs, with their own link and header', { skip }, async () => {
  const gone = await candidate('partie@example.org');
  const stays = await candidate('reste@example.org');
  await off.setEmailsOff({ id: gone, email: 'partie@example.org' }, true);
  const realFetch = globalThis.fetch;
  const out = [];
  process.env.RESEND_API_KEY = 're_test'; process.env.RESEND_MIN_GAP_MS = '0';
  globalThis.fetch = async (_u, o) => { out.push(JSON.parse(o.body)); return new Response('{"id":"x"}', { status: 200 }); };
  try {
    await db.setSetting('reminders_enabled', 'true');
    const report = await reminders.runReminders();
    assert.deepEqual(report.due.map((x) => x.id), [stays]);
    assert.equal(await reminders.sendReminderNow(gone), 'off');
    assert.equal((await raw`select reminders_sent from candidates where id=${gone}`)[0].reminders_sent, 0);

    const list = await greetings.greetingRecipients();
    assert.deepEqual(list.map((x) => [x.id, x.off]).sort((a, b) => a[0] - b[0]), [[gone, true], [stays, false]]);
    assert.deepEqual(await greetings.sendGreetings([gone, stays]), { sent: 1, logged: 0, failed: 0 });
    await greetings.sendGreetingsTest('moi@example.org');
  } finally {
    globalThis.fetch = realFetch; delete process.env.RESEND_API_KEY; delete process.env.RESEND_MIN_GAP_MS;
  }
  assert.deepEqual(await kinds(), [`candidate_reminder_1 ${stays}`, `greetings_2027 ${stays}`, 'greetings_2027_test null']);
  const token = off.stopToken({ id: stays, email: 'reste@example.org' });
  for (const m of out.filter((x) => x.to[0] === 'reste@example.org')) {
    assert.deepEqual(m.headers, { 'List-Unsubscribe': `<https://shespeaks.test/api/desabonnement?d=${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    assert.ok(m.text.includes(`/desabonnement?d=${token}&lang=fr`));
  }
  assert.equal((await raw`select 1 from email_log where position(${token} in body_text) > 0`).length, 0, 'the log does not keep the link');
});

test('the calendar pass and the proposal reminder hold back too, and nothing is claimed', { skip }, async () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const now = new Date(`${day(0)}T09:00:00Z`);
  await db.setSetting('interest_deadline', day(3)); await db.setSetting('calendar_reminders_enabled', 'true');
  const id = await candidate('calendrier@example.org');
  await off.setEmailsOff({ id, email: 'calendrier@example.org' }, true);
  const r = await calendar.runCalendarReminders(now);
  assert.equal(r.sent, 0);
  assert.match(r.due.find((x) => x.id === id).held, /ne veut plus/);
  assert.equal((await raw`select 1 from calendar_reminders`).length, 0);
  const waiting = await candidate('attend@example.org', { completed_at: '2026-01-02', status: 'diagnostic_recu', current_screen: 'done' });
  await raw`insert into proposals (candidate_id, kind, payload, state, sent_at) values (${waiting}, 'sujet', '{}', 'envoyee', '2026-01-03')`;
  await off.setEmailsOff({ id: waiting, email: 'attend@example.org' }, true);
  assert.deepEqual(await reminders.remindPendingProposals(now), []);
  await off.setEmailsOff({ id: waiting, email: 'attend@example.org' }, false);
  assert.deepEqual(await reminders.remindPendingProposals(now), [waiting], 'she wants them again: the reminder was not used up');
  await db.setSetting('interest_deadline', ''); await db.setSetting('calendar_reminders_enabled', 'false');
});

test('the team notes it on the fiche: her coach may, another coach may not', { skip }, async () => {
  const coach = async (name) => { const [{ id }] = await raw`insert into coaches (name, email) values (${name}, ${`${name}@example.org`}) returning id`; await raw`insert into team_roles (coach_id, role) values (${id}, 'coach')`; return id; };
  const signIn = async (coachId) => { globalThis.__ssCookies[COACH_COOKIE] = await sessions.createSession({ subject: 'coach', coachId }); };
  const [hers, stranger] = [await coach('sienne'), await coach('autre')];
  const id = await candidate('fiche@example.org', { coach_id: hers });
  const form = (on) => { const f = new FormData(); f.append('id', String(id)); f.append('on', on); return f; };
  await signIn(stranger);
  await assert.rejects(() => actions.emailsOffAction(form('1')), /Candidate%20introuvable/);
  assert.equal(await since(id), null);
  await signIn(hers);
  await assert.rejects(() => actions.emailsOffAction(form('1')), /msg=/);
  assert.ok(await since(id));
  await assert.rejects(() => actions.remindNowAction(form('1')), /err=.*ne%20veut%20plus/);
  await assert.rejects(() => actions.emailsOffAction(form('0')), /msg=/);
  assert.equal(await since(id), null);
});
