// The coach space and Vigie: an admin's address change is judged by Vigie, deletion tells Vigie to forget, « J'ai vérifié » needs
// candidates.follow. Vigie is a stand-in injected with setVigieFetch. Run: npm run test:db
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
let dbName = ''; let dataDir = ''; let actions; let sessions; let vigie; let decision; let COACH_COOKIE; let raw;
let C, D, A; // a coach alone, another coach alone, an admin who is also a coach

const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

let calls = [];
let reply = () => answer('allow');
let ids = 0;
let vigieDown = false;
const answer = (verdict, reasons = [], extra = {}) => ({
  check_id: `chk_${++ids}`, verdict,
  reasons: reasons.map(([code, field, severity]) => ({ code, field, severity })),
  ...extra,
});
const fakeFetch = async (url, init) => {
  const p = new URL(url).pathname;
  const body = init?.body ? JSON.parse(init.body) : undefined;
  calls.push({ path: p, method: init?.method, body });
  if (vigieDown) throw new TypeError('fetch failed');
  if (p.startsWith('/v1/accounts')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify(reply(body)), { status: 200, headers: { 'content-type': 'application/json' } });
};

before(async () => {
  if (!admin) return;
  dbName = `ss_vadm_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-vadm-'));
  process.env.DATABASE_URL = url; process.env.DATA_DIR = dataDir;
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.RESEND_API_KEY;
  delete process.env.ANTHROPIC_API_KEY; delete process.env.OPENAI_API_KEY;
  actions = await import('../../src/app/admin/actions.ts');
  sessions = await import('../../src/lib/sessions.ts');
  vigie = await import('../../src/lib/vigie.ts');
  decision = await import('../../src/lib/vigie-decision.ts');
  ({ COACH_COOKIE } = await import('../../src/lib/session-cookies.ts'));
  raw = postgres(url, { max: 2, onnotice: () => {} });
  C = await member('Coach C', ['coach']);
  D = await member('Coach D', ['coach']);
  A = await member('Admin A', ['admin', 'coach']);
});
beforeEach(() => {
  if (!admin) return;
  globalThis.__ssCookies = {};
  process.env.VIGIE_URL = 'https://vigie.test'; process.env.VIGIE_API_KEY = 'test-key';
  vigie.setVigieFetch(fakeFetch);
  calls = []; reply = () => answer('allow'); vigieDown = false;
});
after(async () => {
  if (!admin) return;
  vigie.setVigieFetch(null); delete process.env.VIGIE_URL; delete process.env.VIGIE_API_KEY;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function member(name, roles) {
  const email = `${name.toLowerCase().replace(/\s+/g, '-')}-${crypto.randomBytes(3).toString('hex')}@example.org`;
  const [{ id }] = await raw`insert into coaches (name, email) values (${name}, ${email}) returning id`;
  for (const role of roles) await raw`insert into team_roles (coach_id, role) values (${id}, ${role})`;
  return id;
}
const signIn = async (coachId) => { globalThis.__ssCookies[COACH_COOKIE] = await sessions.createSession({ subject: 'coach', coachId }); };
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, String(v)); return f; };
const candidate = async (coachId, extra = {}) => {
  const t = crypto.randomBytes(4).toString('hex');
  const [{ id }] = await raw`insert into candidates (name, email, whatsapp, locale, status, current_screen, coach_id)
    values (${'Cand ' + t}, ${t + '@example.org'}, '+237 612 345 678', 'fr', 'en_cours', 'profile', ${coachId}) returning id`;
  if (extra.review) await raw`update candidates set vigie_verdict='review', vigie_reasons=${JSON.stringify([{ code: 'ip_vpn', field: 'ip' }])}::jsonb where id=${id}`;
  return id;
};
const row = async (id) => (await raw`select * from candidates where id = ${id}`)[0];
const checks = () => calls.filter((c) => c.path === '/v1/check');

test('admin email change refused with reasons in clear', { skip }, async () => {
  const id = await candidate(A); const before = (await row(id)).email;
  await signIn(A);
  reply = () => answer('block', [['email_disposable_domain', 'email', 'block']]);
  const r = await import('../../src/lib/data.ts').then((d) => d.changeCandidateEmail(id, 'someone@mailinator-like.example'));
  assert.equal(r.ok, false);
  assert.ok(r.msg.includes(decision.reasonLabel('email_disposable_domain')), r.msg);
  assert.equal((await row(id)).email, before, 'address unchanged');
  assert.equal(checks()[0].body.account_ref, String(id));
  assert.equal(checks()[0].body.ip, undefined, 'no IP for an admin change');
  // an undeliverable domain is a field error for the form: the admin reads it as the reason
  reply = () => answer('block', [['email_domain_no_mail', 'email', 'block']]);
  const r2 = await import('../../src/lib/data.ts').then((d) => d.changeCandidateEmail(id, 'someone@nomail.example'));
  assert.equal(r2.msg, 'Adresse refusée : ' + decision.reasonLabel('email_domain_no_mail'));
});

test('admin email change to a blocked domain: the rule refuses it and Vigie is not asked', { skip }, async () => {
  const id = await candidate(A); const before = (await row(id)).email;
  await raw`insert into email_domain_rules (domain, kind) values ('bloque-adm.org', 'block')`;
  (await import('../../src/lib/email-domains.ts')).clearDomainRulesCache();
  const { changeCandidateEmail } = await import('../../src/lib/data.ts');
  const { DICT } = await import('../../src/lib/i18n.ts');
  assert.deepEqual(await changeCandidateEmail(id, 'someone@bloque-adm.org'), { ok: false, msg: DICT.fr.wiz.errors.disposable_email });
  assert.equal(calls.length, 0);
  assert.equal((await row(id)).email, before);
});

test('admin email change accepted, linked after', { skip }, async () => {
  const id = await candidate(A); await signIn(A);
  await actions.changeCandidateEmailAction(form({ id, email: 'New.Address@example.org' })).catch((e) => assert.match(e.message, /^redirect /));
  const c = await row(id);
  assert.equal(c.email, 'new.address@example.org');
  assert.equal(c.vigie_verdict, 'allow');
  const link = calls.find((x) => x.path === '/v1/accounts');
  assert.deepEqual(link.body, { check_id: c.vigie_check_id, account_ref: String(id) });
  assert.equal(calls.indexOf(link), calls.length - 1);
});

test('admin email change keeps a typo as a review reason', { skip }, async () => {
  const id = await candidate(A);
  reply = () => { const o = answer('review', [['email_domain_typo', 'email', 'review']]); o.reasons[0].detail = 'gmail.com'; return o; };
  const { changeCandidateEmail } = await import('../../src/lib/data.ts');
  const r = await changeCandidateEmail(id, 'x@gmial.com');
  assert.equal(r.ok, true);
  const c = await row(id);
  assert.equal(c.vigie_verdict, 'review');
  assert.deepEqual(c.vigie_reasons, [{ code: 'email_domain_typo', field: 'email' }]);
});

test('admin email change ignores the old number', { skip }, async () => {
  const id = await candidate(A);
  reply = () => answer('block', [['phone_already_used', 'phone', 'block']], { phone: { line_type: 'fixed_line' } });
  const { changeCandidateEmail } = await import('../../src/lib/data.ts');
  const r = await changeCandidateEmail(id, 'fresh@example.org');
  assert.deepEqual(r, { ok: true, changed: true });
  assert.equal((await row(id)).email, 'fresh@example.org');
  assert.deepEqual((await row(id)).vigie_reasons ?? [], [], 'the number is not re-judged');
});

test('delete forgets the dossier in Vigie', { skip }, async () => {
  const id = await candidate(A); await signIn(A);
  await assert.rejects(actions.deleteCandidateAction(form({ id, confirm: 'SUPPRIMER' })), /^Error: redirect \/admin\/candidates/);
  assert.equal((await raw`select count(*)::int as n from candidates where id=${id}`)[0].n, 0);
  const del = calls.find((c) => c.method === 'DELETE');
  assert.equal(new URL('https://x' + del.path).pathname, `/v1/accounts/${id}`);

  const id2 = await candidate(A); vigieDown = true; calls = [];
  const err = await actions.deleteCandidateAction(form({ id: id2, confirm: 'SUPPRIMER' })).then(() => null, (e) => e);
  assert.equal((await raw`select count(*)::int as n from candidates where id=${id2}`)[0].n, 0, 'deleted although Vigie is down');
  const to = new URL(err.message.replace(/^redirect /, ''), 'https://x');
  assert.equal(to.pathname, '/admin/candidates');
  assert.match(to.searchParams.get('err') ?? '', /Candidate supprimée.*Vigie n’a pas pu oublier/, 'the admin is told');
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 1);
});

test('delete: a failure removing her files does not skip Vigie', { skip }, async () => {
  const id = await candidate(A); await signIn(A);
  // a stored path outside the uploads folder: removing it throws (« bad path »), after the rows are gone
  await raw`insert into photos (candidate_id, filename, mime, size) values (${id}, '../outside.jpg', 'image/jpeg', 1)`;
  calls = [];
  await assert.rejects(actions.deleteCandidateAction(form({ id, confirm: 'SUPPRIMER' })), /bad path/);
  assert.equal((await raw`select count(*)::int as n from candidates where id=${id}`)[0].n, 0);
  assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.path), [`/v1/accounts/${id}`], 'Vigie was asked to forget her');
});

test('clear review needs candidates.follow', { skip }, async () => {
  const theirs = await candidate(D, { review: true });
  await signIn(C);
  await assert.rejects(actions.clearVigieReviewAction(form({ id: theirs })), { message: 'redirect /admin/candidates?err=Candidate%20introuvable' });
  assert.equal((await row(theirs)).vigie_cleared_by, null);
  const mine = await candidate(C, { review: true });
  await assert.rejects(actions.clearVigieReviewAction(form({ id: mine })), /^Error: redirect \/admin\/candidates\/\d+/);
  const c = await row(mine);
  assert.equal(c.vigie_cleared_by, C); assert.ok(c.vigie_cleared_at);
});
