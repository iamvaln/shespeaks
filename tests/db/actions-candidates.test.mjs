// The server actions on one candidate (src/app/admin/actions.ts), called as the fiche calls them, against a real Postgres: each one checks
// its permission and the coach's scope before touching anything, and the hidden fields a coach could forge (coach_id, published, on_home,
// talk_id, photo_id) change nothing out of her reach. Signs members in through the test bench (next-stub.mjs). Run: npm run test:db
import { test, before, after, beforeEach } from 'node:test';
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
let dbName = '';
let dataDir = '';
let actions;
let sessions;
let COACH_COOKIE;
let raw;
let ev;
let C, D, A; // a coach alone, another coach alone, an admin who is also a coach

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_actcand_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-actcand-'));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = dataDir;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  // never a real provider: emails are only recorded, and no AI service can be reached
  delete process.env.RESEND_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  actions = await import('../../src/app/admin/actions.ts');
  sessions = await import('../../src/lib/sessions.ts');
  ({ COACH_COOKIE } = await import('../../src/lib/session-cookies.ts'));
  raw = postgres(url, { max: 2, onnotice: () => {} });
  C = await member('Coach C', ['coach']);
  D = await member('Coach D', ['coach']);
  A = await member('Admin A', ['admin', 'coach']);
  [{ id: ev }] = await raw`insert into devfest_events (city, name, title, event_date) values ('yaounde', 'Yaoundé', 'DevFest Yaoundé 2026', '2026-11-21') returning id`;
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => { globalThis.__ssCookies = {}; });

async function member(name, roles) {
  const email = `${name.toLowerCase().replace(/\s+/g, '-')}-${crypto.randomBytes(3).toString('hex')}@example.org`;
  const [{ id }] = await raw`insert into coaches (name, email) values (${name}, ${email}) returning id`;
  for (const role of roles) await raw`insert into team_roles (coach_id, role) values (${id}, ${role})`;
  return id;
}
const signIn = async (coachId) => { globalThis.__ssCookies[COACH_COOKIE] = await sessions.createSession({ subject: 'coach', coachId }); };
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, String(v)); return f; };

/** A candidate with something in every table an action could write to: subject, track, note, message, answered proposal, photo, talk and stage photo. */
async function rich(coachId) {
  const token = crypto.randomBytes(4).toString('hex');
  const [{ id }] = await raw`insert into candidates (name, email, locale, city, branch, status, current_screen, completed_at, coach_id)
    values (${'Cand ' + token}, ${token + '@example.org'}, 'fr', 'yaounde', 'A', 'diagnostic_recu', 'done', now() at time zone 'utc', ${coachId}) returning id`;
  await raw`insert into subjects (candidate_id, title, abstract) values (${id}, 'Un sujet', 'Un résumé')`;
  const [{ id: track }] = await raw`insert into tracks (candidate_id, title, format, origin, position) values (${id}, 'Une piste', 'talk', 'coach', 0) returning id`;
  await raw`insert into notes (candidate_id, coach_id, text) values (${id}, ${coachId}, 'une note')`;
  await raw`insert into messages (candidate_id, author, body) values (${id}, 'candidate', 'bonjour')`;
  await raw`insert into proposals (candidate_id, kind, payload, state, response, answered_at) values (${id}, 'sujet', '{}', 'repondue', 'changements', now() at time zone 'utc')`;
  const [{ id: photo }] = await raw`insert into photos (candidate_id, filename, mime, size) values (${id}, ${id + '/p.jpg'}, 'image/jpeg', 10) returning id`;
  await raw`update candidates set selected_photo_id = ${photo} where id = ${id}`;
  const [{ id: talk }] = await raw`insert into talks (candidate_id, event_id, published, public_name) values (${id}, ${ev}, 0, 'Cand') returning id`;
  const [{ id: talkPhoto }] = await raw`insert into talk_photos (talk_id, filename, mime, size) values (${talk}, ${'talks/' + talk + '/a.jpg'}, 'image/jpeg', 10) returning id`;
  return { id, track, photo, talk, talkPhoto };
}

const TABLES = ['candidates', 'notes', 'messages', 'proposals', 'tracks', 'subjects', 'talks', 'talk_photos', 'email_log'];
const snapshot = async () => {
  const out = {};
  for (const t of TABLES) out[t] = JSON.stringify(await raw.unsafe(`select * from ${t} x order by x::text`));
  return out;
};
const NOT_FOUND = 'redirect /admin/candidates?err=Candidate%20introuvable';
/** What an action answers when it was refused: the list, with « Candidate introuvable », and not one row written. */
async function refused(name, call) {
  const before = await snapshot();
  await assert.rejects(call(), (e) => { assert.equal(e.message, NOT_FOUND, name); return true; });
  assert.deepEqual(await snapshot(), before, `${name} wrote nothing`);
}

/** Every action of the fiche, with a minimal form that would write something if it were let through. */
const everyAction = (t, otherCoach) => [
  ['followUpAction', { id: t.id, status: 'retenue', was_status: 'diagnostic_recu', coach_id: otherCoach, was_coach: '', next_point_date: '2027-01-10', was_date: '' }],
  ['addNoteAction', { id: t.id, text: 'forgée' }],
  ['changeCandidateEmailAction', { id: t.id, email: 'forged@example.org' }],
  ['saveSubjectAction', { id: t.id, title: 'Forgé', abstract: 'Forgé' }],
  ['suggestTracksAction', { cid: t.id, ai_brief: 'forgé', provider: 'claude' }],
  ['improveSubjectAction', { cid: t.id, ai_brief: 'forgé', provider: 'openai' }],
  ['trackAction', { cid: t.id, op: 'delete', track_id: t.track }],
  ['sendChoiceAction', { cid: t.id }],
  ['sendSubjectAction', { cid: t.id }],
  ['reopenExchangesAction', { cid: t.id }],
  ['reopenExchangesRedirectAction', { cid: t.id }],
  ['selectPhotoAction', { id: t.id, photo_id: '' }],
  ['requestPhotoAction', { cid: t.id, comment: 'une autre' }],
  ['validatePhotoAction', { cid: t.id, photo_id: t.photo }],
  ['remindNowAction', { id: t.id }],
  ['markHandledAction', { cid: t.id }],
  ['messageAction', { cid: t.id, body: 'forgé' }],
  ['admitLateAction', { id: t.id, on: '1' }],
  ['deleteCandidateAction', { id: t.id, confirm: 'SUPPRIMER' }],
  ['saveTalkAction', { id: t.id, public_name: 'Forgé', tagline_fr: 'forgé' }],
  ['talkPhotoAction', { id: t.id, talk_id: t.talk, photo_id: t.talkPhoto, op: 'delete' }],
];

test('every candidate action refuses another coach\'s candidate', { skip }, async () => {
  const theirs = await rich(D);
  await signIn(C);
  for (const [name, fields] of everyAction(theirs, C)) {
    assert.equal(typeof actions[name], 'function', name);
    await refused(name, () => actions[name](form(fields)));
  }
  // the same with an id that names no candidate, or not even a number
  for (const id of ['999999', 'abc', '-1', '1.5']) {
    await refused(`addNoteAction(${id})`, () => actions.addNoteAction(form({ id, text: 'x' })));
    await refused(`messageAction(${id})`, () => actions.messageAction(form({ cid: id, body: 'x' })));
  }
});

test('admin-only candidate actions refuse a coach on her own candidate', { skip }, async () => {
  const mine = await rich(C);
  await signIn(C);
  await refused('changeCandidateEmailAction', () => actions.changeCandidateEmailAction(form({ id: mine.id, email: 'new@example.org' })));
  await refused('admitLateAction', () => actions.admitLateAction(form({ id: mine.id, on: '1' })));
  await refused('deleteCandidateAction', () => actions.deleteCandidateAction(form({ id: mine.id, confirm: 'SUPPRIMER' })));
});

test('a coach\'s forged coach_id changes nothing', { skip }, async () => {
  const mine = await rich(C);
  await signIn(C);
  await assert.rejects(
    actions.followUpAction(form({ id: mine.id, status: 'retenue', was_status: 'diagnostic_recu', coach_id: D, was_coach: C, next_point_date: '', was_date: '' })),
    { message: `redirect /admin/candidates/${mine.id}?msg=${encodeURIComponent('Suivi enregistré')}` },
  );
  const [row] = await raw`select status, coach_id from candidates where id = ${mine.id}`;
  assert.equal(row.status, 'retenue', 'the status is written');
  assert.equal(row.coach_id, C, 'the coach stays');
  // only the coach « changed »: nothing to save
  await assert.rejects(
    actions.followUpAction(form({ id: mine.id, status: 'retenue', was_status: 'retenue', coach_id: D, was_coach: C, next_point_date: '', was_date: '' })),
    { message: `redirect /admin/candidates/${mine.id}?msg=${encodeURIComponent('Rien n’a changé')}` },
  );
  assert.equal((await raw`select coach_id from candidates where id = ${mine.id}`)[0].coach_id, C);
  assert.equal((await raw`select count(*)::int as n from email_log where kind = 'coach_assigned'`)[0].n, 0, 'nobody is told');
});

test('a coach\'s forged publish flags change nothing', { skip }, async () => {
  const mine = await rich(C);
  await signIn(C);
  await assert.rejects(
    actions.saveTalkAction(form({ id: mine.id, published: '1', on_home: '1', public_name: 'Ada', tagline_fr: 'Accroche', quote_fr: 'Une citation' })),
    { message: `redirect /admin/candidates/${mine.id}?tab=site&msg=${encodeURIComponent('Enregistré (pas publié)')}` },
  );
  let [t] = await raw`select * from talks where id = ${mine.talk}`;
  assert.equal(t.public_name, 'Ada', 'the texts are written');
  assert.equal(t.tagline_fr, 'Accroche');
  assert.equal(t.published, 0, 'not published');
  assert.equal(t.on_home, 0, 'not on the home page');
  assert.equal(t.published_at, null);

  // a talk already published (by an admin), saved by the coach without the boxes: it stays published and on the home page
  await raw`update talks set published = 1, published_at = now() at time zone 'utc', on_home = 1 where id = ${mine.talk}`;
  await assert.rejects(
    actions.saveTalkAction(form({ id: mine.id, public_name: 'Ada L.', tagline_fr: 'Accroche 2', quote_fr: 'Une citation' })),
    { message: `redirect /admin/candidates/${mine.id}?tab=site&msg=${encodeURIComponent('Enregistré : son talk est sur le site')}` },
  );
  [t] = await raw`select * from talks where id = ${mine.talk}`;
  assert.equal(t.public_name, 'Ada L.');
  assert.equal(t.published, 1, 'still published');
  assert.equal(t.on_home, 1, 'still on the home page');
});

test('an admin\'s publish flags are taken from the form', { skip }, async () => {
  const theirs = await rich(D);
  await signIn(A);
  await assert.rejects(
    actions.saveTalkAction(form({ id: theirs.id, published: '1', public_name: 'Ada' })),
    { message: `redirect /admin/candidates/${theirs.id}?tab=site&msg=${encodeURIComponent('Enregistré : son talk est sur le site')}` },
  );
  assert.equal((await raw`select published from talks where id = ${theirs.talk}`)[0].published, 1);
  await assert.rejects(actions.saveTalkAction(form({ id: theirs.id, public_name: 'Ada' })), /Enregistr%C3%A9%20\(pas%20publi%C3%A9\)/);
  assert.equal((await raw`select published from talks where id = ${theirs.talk}`)[0].published, 0);
});

test('talkPhotoAction with another candidate\'s talk_id', { skip }, async () => {
  const mine = await rich(C);
  const theirs = await rich(D);
  await signIn(C);
  const before = await snapshot();
  await assert.rejects(
    actions.talkPhotoAction(form({ id: mine.id, talk_id: theirs.talk, photo_id: theirs.talkPhoto, op: 'delete' })),
    { message: `redirect /admin/candidates/${mine.id}?tab=site&err=${encodeURIComponent('Talk introuvable')}` },
  );
  assert.deepEqual(await snapshot(), before, 'nothing deleted');
});

test('selectPhotoAction with another candidate\'s photo_id', { skip }, async () => {
  const mine = await rich(C);
  const theirs = await rich(D);
  await signIn(C);
  await assert.rejects(
    actions.selectPhotoAction(form({ id: mine.id, photo_id: theirs.photo })),
    { message: `redirect /admin/candidates/${mine.id}?tab=photos&err=${encodeURIComponent('Photo introuvable')}` },
  );
  assert.equal((await raw`select selected_photo_id from candidates where id = ${mine.id}`)[0].selected_photo_id, mine.photo, 'unchanged');
  // her own photo, and un-selecting, still work
  await assert.rejects(actions.selectPhotoAction(form({ id: mine.id, photo_id: '' })), /msg=Photo%20non%20retenue/);
  assert.equal((await raw`select selected_photo_id from candidates where id = ${mine.id}`)[0].selected_photo_id, null);
  await assert.rejects(actions.selectPhotoAction(form({ id: mine.id, photo_id: mine.photo })), /msg=Photo%20retenue/);
  assert.equal((await raw`select selected_photo_id from candidates where id = ${mine.id}`)[0].selected_photo_id, mine.photo);
});

test('a coach works on her own candidate', { skip }, async () => {
  const mine = await rich(C);
  await signIn(C);
  await assert.rejects(actions.addNoteAction(form({ id: mine.id, text: 'la mienne' })), /msg=Note%20ajout%C3%A9e/);
  assert.equal((await raw`select count(*)::int as n from notes where candidate_id = ${mine.id} and coach_id = ${C} and text = 'la mienne'`)[0].n, 1);
  await assert.rejects(actions.messageAction(form({ cid: mine.id, body: 'bonjour à toi' })), /msg=Message%20envoy%C3%A9/);
  assert.equal((await raw`select count(*)::int as n from messages where candidate_id = ${mine.id} and author = 'coach' and coach_id = ${C}`)[0].n, 1);
  // AI suggestions: past the gate, refused for want of a key (never a real call)
  await assert.rejects(actions.suggestTracksAction(form({ cid: mine.id, ai_brief: 'ma précision', provider: 'claude' })), /err=Claude%20%3A%20Les%20suggestions/);
  assert.equal((await raw`select ai_brief from candidates where id = ${mine.id}`)[0].ai_brief, 'ma précision');
});

test('admin + coach works on any candidate', { skip }, async () => {
  const theirs = await rich(D);
  await signIn(A);
  await assert.rejects(actions.addNoteAction(form({ id: theirs.id, text: 'de l’admin' })), /msg=Note%20ajout%C3%A9e/);
  assert.equal((await raw`select count(*)::int as n from notes where candidate_id = ${theirs.id} and coach_id = ${A}`)[0].n, 1);
  await assert.rejects(
    actions.followUpAction(form({ id: theirs.id, status: 'diagnostic_recu', was_status: 'diagnostic_recu', coach_id: C, was_coach: D, next_point_date: '', was_date: '' })),
    { message: `redirect /admin/candidates/${theirs.id}?msg=${encodeURIComponent('Suivi enregistré')}` },
  );
  assert.equal((await raw`select coach_id from candidates where id = ${theirs.id}`)[0].coach_id, C);
  const [cEmail] = await raw`select email from coaches where id = ${C}`;
  const sent = await raw`select to_addr from email_log where kind = 'coach_assigned' and candidate_id = ${theirs.id}`;
  assert.deepEqual(sent.map((s) => s.to_addr), [cEmail.email], 'one coach_assigned email, to C');
  // a person who cannot be assigned: the refusal is said, nothing moves
  await assert.rejects(
    actions.followUpAction(form({ id: theirs.id, status: 'diagnostic_recu', was_status: 'diagnostic_recu', coach_id: 999999, was_coach: C, next_point_date: '', was_date: '' })),
    { message: `redirect /admin/candidates/${theirs.id}?err=${encodeURIComponent('Choisis une personne active qui a le rôle coach.')}` },
  );
  assert.equal((await raw`select coach_id from candidates where id = ${theirs.id}`)[0].coach_id, C);
});

/** An unfinished candidate with an address, of this coach, who can still be reminded. */
async function waiting(coachId) {
  const token = crypto.randomBytes(4).toString('hex');
  const [{ id }] = await raw`insert into candidates (name, email, status, current_screen, coach_id)
    values (${'W ' + token}, ${token + '@example.org'}, 'en_cours', 'c2', ${coachId}) returning id`;
  return id;
}
const redirectOf = async (p) => { try { await p; } catch (e) { return decodeURIComponent(e.message); } assert.fail('no redirect'); };

test('remindNowAction without emails.view', { skip }, async () => {
  await signIn(C);
  const logged = await redirectOf(actions.remindNowAction(form({ id: await waiting(C) })));
  assert.match(logged, /err=Rappel non envoyé/);
  assert.doesNotMatch(logged, /page Emails/);

  const saved = { key: process.env.RESEND_API_KEY, url: process.env.RESEND_API_URL, gap: process.env.RESEND_MIN_GAP_MS };
  process.env.RESEND_API_KEY = 'x'; process.env.RESEND_API_URL = 'http://127.0.0.1:9'; process.env.RESEND_MIN_GAP_MS = '0'; // nothing listens there: the send fails
  let failed;
  try { failed = await redirectOf(actions.remindNowAction(form({ id: await waiting(C) }))); } finally {
    for (const [env, v] of [['RESEND_API_KEY', saved.key], ['RESEND_API_URL', saved.url], ['RESEND_MIN_GAP_MS', saved.gap]]) { if (v === undefined) delete process.env[env]; else process.env[env] = v; }
  }
  assert.match(failed, /err=Le rappel n’est pas parti/);
  assert.doesNotMatch(failed, /page Emails/);

  // with emails.view, the page is named
  await signIn(A);
  assert.match(await redirectOf(actions.remindNowAction(form({ id: await waiting(D) }))), /page Emails/);
});
