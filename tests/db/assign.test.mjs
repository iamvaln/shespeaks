// Assignment of candidates and the team emails that follow it, against a real Postgres. Run: npm run test:db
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
let data, diag, assign, rem, raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_assign_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  data = await import('../../src/lib/data.ts');
  diag = await import('../../src/lib/diagnostic.ts');
  assign = await import('../../src/lib/assign.ts');
  rem = await import('../../src/lib/reminders.ts');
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
const member = async (name, roles, active = 1) => {
  const email = `${name.toLowerCase().replace(/\W/g, '')}${n++}@example.org`;
  const [{ id }] = await raw`insert into coaches (name, email, active) values (${name}, ${email}, ${active}) returning id`;
  for (const r of roles) await raw`insert into team_roles (coach_id, role) values (${id}, ${r})`;
  return { id, name, email };
};
const emails = (rs) => rs.map((r) => r.email).sort();
const candidateOf = async (coachId, name = 'Awa') =>
  (await raw`insert into candidates (name, email, locale, coach_id) values (${name}, ${`c${n++}@example.org`}, 'fr', ${coachId}) returning *`)[0];
const clearTeam = async () => {
  await raw`update coaches set active = 0`;
  await raw`delete from team_roles`;
  await raw`insert into settings (key, value) values ('notification_email', '') on conflict (key) do update set value = ''`;
};

test('a new candidate has no coach, even with active coaches', { skip }, async () => {
  await member('Coach', ['coach']);
  const c = await data.createCandidate('fr');
  assert.equal(c.coach_id, null);
});

test('unassigned: the team emails go to every active admin', { skip }, async () => {
  await clearTeam();
  const a1 = await member('Ada', ['admin']);
  const a2 = await member('Bo', ['admin', 'coach']);
  await member('Off', ['admin'], 0);
  await member('Solo', ['coach']);
  const c = await candidateOf(null);
  assert.deepEqual(emails(await diag.coachRecipients(c)), emails([a1, a2]));
  await raw`insert into settings (key, value) values ('notification_email', 'team@example.org') on conflict (key) do update set value = excluded.value`;
  assert.deepEqual(emails(await diag.coachRecipients(c)), emails([a1, a2, { email: 'team@example.org' }]));
});

test('assigned: only her coach (and the notification address)', { skip }, async () => {
  await clearTeam();
  await member('Ada', ['admin']);
  const co = await member('Coach', ['coach']);
  const c = await candidateOf(co.id);
  assert.deepEqual(emails(await diag.coachRecipients(c)), [co.email]);
  await raw`insert into settings (key, value) values ('notification_email', 'team@example.org') on conflict (key) do update set value = excluded.value`;
  assert.deepEqual(emails(await diag.coachRecipients(c)), emails([co, { email: 'team@example.org' }]));
});

test('assigned to someone who lost the coach role, or is inactive: the admins', { skip }, async () => {
  await clearTeam();
  const ad = await member('Ada', ['admin']);
  const lost = await member('Lost', ['admin']); // an admin without the coach role
  const off = await member('Off', ['coach'], 0);
  assert.deepEqual(emails(await diag.coachRecipients(await candidateOf(lost.id))), emails([ad, lost]));
  assert.deepEqual(emails(await diag.coachRecipients(await candidateOf(off.id))), emails([ad, lost]));
});

const assignedMails = (id) => raw`select to_addr, subject, status from email_log where kind = 'coach_assigned' and candidate_id = ${id}`;

test('assignCandidate writes coach_id and emails the person chosen', { skip }, async () => {
  await clearTeam();
  const ad = await member('Ada', ['admin']);
  const co = await member('Coach', ['coach']);
  const c = await candidateOf(null, 'Fatou');
  assert.deepEqual(await assign.assignCandidate(ad, c.id, co.id), { ok: true });
  assert.equal((await raw`select coach_id from candidates where id = ${c.id}`)[0].coach_id, co.id);
  const rows = await assignedMails(c.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].to_addr, co.email);
  assert.equal(rows[0].subject, 'Une candidate t’a été confiée');
  assert.equal(rows[0].status, 'logged');
  assert.ok((await raw`select body_text from email_log where kind='coach_assigned' and candidate_id=${c.id}`)[0].body_text.includes(`/admin/candidates/${c.id}`));
});

test('assigning to oneself sends nothing; unassigning clears coach_id', { skip }, async () => {
  await clearTeam();
  const me = await member('Me', ['admin', 'coach']);
  const c = await candidateOf(null);
  assert.deepEqual(await assign.assignCandidate(me, c.id, me.id), { ok: true });
  assert.equal((await raw`select coach_id from candidates where id = ${c.id}`)[0].coach_id, me.id);
  assert.equal((await assignedMails(c.id)).length, 0);
  assert.deepEqual(await assign.assignCandidate(me, c.id, null), { ok: true });
  assert.equal((await raw`select coach_id from candidates where id = ${c.id}`)[0].coach_id, null);
  assert.equal((await assignedMails(c.id)).length, 0);
});

test('assignCandidate refuses an admin without the coach role and an inactive person, writing nothing', { skip }, async () => {
  await clearTeam();
  const ad = await member('Ada', ['admin', 'coach']);
  const adminOnly = await member('Only', ['admin']);
  const off = await member('Off', ['coach'], 0);
  const c = await candidateOf(ad.id);
  for (const target of [adminOnly, off]) {
    assert.deepEqual(await assign.assignCandidate(ad, c.id, target.id), { ok: false, msg: 'Choisis une personne active qui a le rôle coach.' });
  }
  assert.equal((await raw`select coach_id from candidates where id = ${c.id}`)[0].coach_id, ad.id);
  assert.equal((await assignedMails(c.id)).length, 0);
});

test("the digest counts only the recipient's proposal reminders", { skip }, async () => {
  await clearTeam();
  await raw`insert into settings (key, value) values ('reminders_enabled', 'true') on conflict (key) do update set value = 'true'`;
  const c1 = await member('Un', ['coach']);
  const c2 = await member('Deux', ['coach']);
  const stalled = async (coach) => {
    const c = await candidateOf(coach.id, `Stalled${coach.id}`);
    await raw`update candidates set status='en_cours', completed_at=null, city='Yaoundé', last_activity_at=(now() at time zone 'utc') - interval '3 days' where id=${c.id}`;
    return c;
  };
  const proposed = async (coach) => {
    const c = await candidateOf(coach.id, `Prop${coach.id}`);
    await raw`update candidates set status='sujet_valide' where id=${c.id}`;
    await raw`insert into subjects (candidate_id, title, abstract) values (${c.id}, 'T', 'A')`;
    await raw`insert into proposals (candidate_id, kind, payload, state, sent_at) values (${c.id}, 'sujet', '{}', 'envoyee', (now() at time zone 'utc') - interval '60 hours')`;
    return c;
  };
  // their event is still ahead: nobody is reminded to finish a form that is closed
  await raw`insert into devfest_events (city, name, event_date) values ('yaounde', 'Yaoundé', to_char(current_date + 60, 'YYYY-MM-DD')) on conflict (city) do update set event_date = excluded.event_date, cfp_close_date = null`;
  await stalled(c1); await stalled(c2); await proposed(c1); await proposed(c2);
  const report = await rem.runReminders(new Date());
  assert.equal(report.proposalReminders, 2);
  for (const co of [c1, c2]) {
    const [row] = await raw`select body_text from email_log where kind='coach_stalled_digest' and to_addr=${co.email}`;
    assert.ok(row, `digest for ${co.name}`);
    assert.match(row.body_text, /Propositions relancées ce matin\s*:\s*1(?!\d)/);
  }
});
