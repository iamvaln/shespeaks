// The admin-only server actions (events, team, roles, settings, domain rules, stuck dossiers, articles) against a real Postgres: a coach
// alone is refused before anything is written; the team actions go through the team rules. Signs members in through the test bench (next-stub.mjs). Run: npm run test:db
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
let C, D, A; // a coach alone, another coach alone, an admin who is also a coach

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_actadm_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-actadm-'));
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
const rolesOf = async (id) => (await raw`select role from team_roles where coach_id=${id} order by role`).map((r) => r.role);

const TABLES = ['devfest_events', 'coaches', 'team_roles', 'settings', 'email_domain_rules', 'articles', 'email_log', 'calendar_reminders'];
const snapshot = async () => {
  const out = {};
  for (const t of TABLES) out[t] = JSON.stringify(await raw.unsafe(`select * from ${t} x order by x::text`));
  return out;
};
const NOT_FOUND = 'redirect /admin?err=Introuvable';

test('a coach alone is refused by every admin-only action, and nothing is written', { skip }, async () => {
  await signIn(C);
  const calls = [
    ['saveEventAction', { title: 'Nouveau', name: 'Nouveau' }],
    ['inviteCoachAction', { name: 'Zoé', email: 'zoe@example.org', role_coach: '1' }],
    ['toggleCoachAction', { id: D }],
    ['setRolesAction', { id: D, role_admin: '1', role_coach: '1' }],
    ['saveSettingsAction', { notification_email: 'x@example.org' }],
    ['recoverStuckAction', {}],
    ['testGreetingsAction', {}],
    ['sendGreetingsAction', { ids: 1 }],
    ['saveDomainRuleAction', { domain: 'bad.org', kind: 'block' }],
    ['deleteDomainRuleAction', { id: 1 }],
    ['createArticleAction', {}],
    ['saveArticleAction', { id: 1, title_fr: 'x' }],
    ['publishArticleAction', { id: 1, on: '1' }],
    ['deleteArticleAction', { id: 1, confirm: 'SUPPRIMER' }],
    ['articlePhotoAction', { id: 1, photo_id: 1, op: 'delete' }],
    ['translateArticleAction', { id: 1 }],
  ];
  const before = await snapshot();
  for (const [name, fields] of calls) {
    await assert.rejects(() => actions[name](form(fields)), (e) => { assert.equal(e.message, NOT_FOUND, name); return true; });
  }
  assert.deepEqual(await snapshot(), before);
});

test('an admin invites with the roles ticked, recorded as given by her; none ticked creates nobody', { skip }, async () => {
  await signIn(A);
  await assert.rejects(() => actions.inviteCoachAction(form({ name: 'Nul', email: 'nul@example.org' })), (e) => { assert.equal(e.message, 'redirect /admin/coaches?err=Coche%20au%20moins%20un%20r%C3%B4le.'); return true; });
  assert.equal((await raw`select 1 from coaches where email='nul@example.org'`).length, 0);
  await assert.rejects(() => actions.inviteCoachAction(form({ name: 'Ada', email: 'ada@example.org', role_admin: '1' })), /redirect \/admin\/coaches/);
  const [{ id }] = await raw`select id from coaches where email='ada@example.org'`;
  assert.deepEqual(await rolesOf(id), ['admin']);
  const [g] = await raw`select granted_by from team_roles where coach_id=${id}`;
  assert.equal(g.granted_by, A);
});

test('setRolesAction changes roles, and refuses to remove the last admin', { skip }, async () => {
  const saved = await raw`select coach_id, role, granted_by from team_roles`;
  try {
    await raw`delete from team_roles where role='admin' and coach_id <> ${A}`; // A is the only admin
    await signIn(A);
    await assert.rejects(() => actions.setRolesAction(form({ id: C, role_admin: '1', role_coach: '1' })), (e) => { assert.equal(e.message, 'redirect /admin/coaches?msg=R%C3%B4les%20mis%20%C3%A0%20jour'); return true; });
    assert.deepEqual(await rolesOf(C), ['admin', 'coach']);
    await assert.rejects(() => actions.setRolesAction(form({ id: C, role_coach: '1' })), /\?msg=/); // two admins: one may go
    assert.deepEqual(await rolesOf(C), ['coach']);
    await assert.rejects(() => actions.setRolesAction(form({ id: A, role_coach: '1' })), (e) => {
      assert.equal(e.message, `redirect /admin/coaches?err=${encodeURIComponent('Il faut au moins un admin actif.')}`);
      return true;
    });
    assert.ok((await rolesOf(A)).includes('admin'), 'the last admin keeps her role');
  } finally {
    await raw`delete from team_roles`;
    for (const r of saved) await raw`insert into team_roles (coach_id, role, granted_by) values (${r.coach_id}, ${r.role}, ${r.granted_by})`;
  }
});

test('toggleCoachAction: not oneself; a coach is deactivated and her candidates become unassigned', { skip }, async () => {
  await signIn(A);
  await assert.rejects(() => actions.toggleCoachAction(form({ id: A })), (e) => { assert.equal(e.message, 'redirect /admin/coaches?err=Tu%20ne%20peux%20pas%20d%C3%A9sactiver%20ton%20propre%20acc%C3%A8s'); return true; });
  const [{ id: cand }] = await raw`insert into candidates (name, email, locale, city, branch, coach_id) values ('Cand', 'cand-t@example.org', 'fr', 'yaounde', 'A', ${D}) returning id`;
  await assert.rejects(() => actions.toggleCoachAction(form({ id: D })), (e) => { assert.equal(e.message, 'redirect /admin/coaches?msg=Acc%C3%A8s%20mis%20%C3%A0%20jour'); return true; });
  assert.equal((await raw`select active from coaches where id=${D}`)[0].active, 0);
  assert.equal((await raw`select coach_id from candidates where id=${cand}`)[0].coach_id, null);
  await assert.rejects(() => actions.toggleCoachAction(form({ id: D })), /msg=/);
  assert.equal((await raw`select active from coaches where id=${D}`)[0].active, 1);
});

test('the wishes go once to each mailbox ticked, and a failed one can be sent again', { skip }, async () => {
  await signIn(A);
  const add = async (name, email, extra = {}) => (await raw`insert into candidates ${raw({ name, email, locale: 'fr', city: 'yaounde', branch: 'A', ...extra })} returning id`)[0].id;
  const page = (q) => (e) => { assert.ok(e.message.startsWith(`redirect /admin/emails/voeux?${q}`), decodeURIComponent(e.message)); return true; };
  const one = await add('Une', 'une.v@gmail.com');
  const twin = await add('Une bis', 'unev+2@gmail.com'); // the same mailbox
  const started = await add('Commencée', 'commencee-v@example.org');
  const unticked = await add('Décochée', 'decochee-v@example.org');
  const nomail = await add('Sans email', null);
  const { greetingRecipients } = await import('../../src/lib/greetings.ts');
  const listed = (await greetingRecipients()).map((r) => r.id);
  assert.ok(listed.includes(twin) && listed.includes(started) && listed.includes(unticked));
  assert.ok(!listed.includes(one) && !listed.includes(nomail), 'one line per mailbox, none without an address');

  await assert.rejects(() => actions.sendGreetingsAction(form({})), page('err='));
  const ticked = () => { const f = new FormData(); for (const id of [one, twin, started, nomail, 999999]) f.append('ids', String(id)); return f; };
  const sent = async () => (await raw`select to_addr, status from email_log where kind='greetings_2027' order by id`).map((r) => `${r.to_addr} ${r.status}`).sort();

  // Resend refuses: nothing is marked as sent
  const realFetch = globalThis.fetch;
  process.env.RESEND_API_KEY = 're_test'; process.env.RESEND_MIN_GAP_MS = '0';
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ message: 'no' }), { status: 422 });
    await assert.rejects(() => actions.sendGreetingsAction(ticked()), page('err='));
    assert.equal((await raw`select 1 from calendar_reminders where key='greetings:2027'`).length, 0);
    await raw`delete from email_log`;
    const to = [];
    globalThis.fetch = async (_u, o) => { to.push(JSON.parse(o.body)); return new Response(JSON.stringify({ id: 'x' }), { status: 200 }); };
    await Promise.allSettled([actions.sendGreetingsAction(ticked()), actions.sendGreetingsAction(ticked())]); // a double click
    await assert.rejects(() => actions.sendGreetingsAction(ticked()), page('msg=0'));
    assert.deepEqual(to.map((m) => m.to).flat().sort(), ['commencee-v@example.org', 'unev+2@gmail.com']);
    assert.ok(to.every((m) => m.html.includes('/email/bonne-annee-2027.jpg')));
  } finally {
    globalThis.fetch = realFetch; delete process.env.RESEND_API_KEY; delete process.env.RESEND_MIN_GAP_MS;
  }
  assert.deepEqual(await sent(), ['commencee-v@example.org sent', 'unev+2@gmail.com sent']);
  assert.deepEqual((await greetingRecipients()).filter((r) => r.sent).map((r) => r.id).sort((a, b) => a - b), [twin, started].sort((a, b) => a - b));

  await assert.rejects(() => actions.testGreetingsAction(), page('msg='));
  assert.equal((await raw`select to_addr from email_log where kind='greetings_2027_test'`)[0].to_addr, (await raw`select email from coaches where id=${A}`)[0].email);
});
