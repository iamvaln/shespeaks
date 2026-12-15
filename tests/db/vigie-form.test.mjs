// « Ton profil » asks Vigie about new contact details before any code is sent. Run: npm run test:db
import { test, before, after, beforeEach } from 'node:test';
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
let dbName = ''; let diag; let access; let db; let raw; let vigie; let domains; let startDossier;
const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
let n = 10;
const fresh = () => ({ box: `vf${crypto.randomBytes(4).toString('hex')}`, ip: `198.51.100.${n++}` });
const profile = (box, extra = {}) => ({ P1: 'Awa Test', P2: 'douala', P3: '+237 612 345 678', P4: `${box}@example.org`, P6: 'étudiante', P7: '1-3', ...extra });
const count = async (t) => (await raw`select count(*)::int as n from ${raw(t)}`)[0].n;
const row = async (id) => (await raw`select * from candidates where id = ${id}`)[0];

// ---- Vigie stand-in: answers what the test says, records every call -------------------------------------------------------
const sent = [];
const lastCode = () => sent[sent.length - 1].code;
const listenCodes = () => access.setAccessSender(async (to, loc, code) => { sent.push({ to, code }); });
let calls = [];
let reply = () => answer('allow');
let ids = 0;
/** A /v1/check body: verdict, reasons [code, field, severity, detail?], and extra fields (phone…). */
const answer = (verdict, reasons = [], extra = {}) => ({
  check_id: `chk_${++ids}`, verdict,
  reasons: reasons.map(([code, field, severity, detail]) => ({ code, field, severity, ...(detail ? { detail } : {}) })),
  ...extra,
});
const down = () => { throw new TypeError('fetch failed'); };
const checks = () => calls.filter((c) => c.path === '/v1/check');
const links = () => calls.filter((c) => c.path === '/v1/accounts');

const fakeFetch = async (url, init) => {
  const path = new URL(url).pathname;
  const body = init?.body ? JSON.parse(init.body) : undefined;
  const call = { path, method: init?.method, body };
  calls.push(call);
  if (path === '/v1/accounts') {
    // what another connection sees at the moment of the link: only committed rows
    call.seen = (await raw`select id, whatsapp, vigie_check_id from candidates where id = ${Number(body.account_ref)}`)[0] ?? null;
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const out = reply(body);
  call.out = out;
  return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
};

before(async () => {
  if (!admin) return;
  dbName = `ss_vf_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url; process.env.SESSION_SECRET = 'test-secret'; delete process.env.RESEND_API_KEY;
  db = await import('../../src/lib/db.ts');
  diag = await import('../../src/lib/diagnostic.ts');
  access = await import('../../src/lib/access.ts');
  vigie = await import('../../src/lib/vigie.ts');
  domains = await import('../../src/lib/email-domains.ts');
  ({ startDossier } = await import('./start-dossier.mjs'));
  raw = postgres(url, { max: 2, onnotice: () => {} });
  await raw`delete from devfest_events`;
  await raw`insert into devfest_events (city, name, event_date) values ('douala', 'Douala', ${addDays(todayIso(), 60)}), ('yaounde', 'Yaoundé', ${addDays(todayIso(), 70)})`;
});
beforeEach(() => {
  if (!admin) return;
  process.env.VIGIE_URL = 'https://vigie.test'; process.env.VIGIE_API_KEY = 'test-key';
  vigie.setVigieFetch(fakeFetch);
  calls = []; reply = () => answer('allow');
  listenCodes();
});
after(async () => {
  if (!admin) return;
  vigie.setVigieFetch(null); delete process.env.VIGIE_URL; delete process.env.VIGIE_API_KEY;
  await raw?.end(); await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
});

/** A dossier opened through the code, as a visitor does; the code sender is put back afterwards. */
const dossier = async (p, ip, opts) => { const c = await startDossier(p, ip, opts); listenCodes(); return c; };

test('block: no code is sent and the mailbox allowance is untouched', { skip }, async () => {
  const { box, ip } = fresh();
  reply = () => answer('block', [['email_disposable_domain', 'email', 'block']]);
  const codes = await count('login_codes'); const mails = sent.length;
  for (let i = 0; i < 4; i++) {
    const r = await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip);
    assert.deepEqual(r, { ok: false, errors: {}, fatal: 'signup_refused' }, `try ${i + 1}`);
  }
  assert.equal(await count('login_codes'), codes); assert.equal(sent.length, mails);
  assert.equal(checks().length, 4);
  assert.equal(checks()[0].body.account_ref, undefined, 'a new dossier has no account yet');
  assert.equal(checks()[0].body.phone, '+237612345678', 'the number goes in international format');
});

test('review: the dossier is created marked and linked', { skip }, async () => {
  const { box, ip } = fresh();
  reply = () => answer('review', [['ip_vpn', 'ip', 'review']]);
  const r = await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: {}, fatal: 'code_needed' });
  assert.equal(links().length, 0, 'nothing to link before the dossier exists');
  const done = await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  const c = await row(done.candidateId);
  assert.equal(c.vigie_verdict, 'review'); assert.equal(c.vigie_check_id, checks()[0].out.check_id);
  assert.deepEqual(c.vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }]);
  assert.ok(c.vigie_checked_at);
  assert.equal(links().length, 1);
  const [link] = links();
  assert.equal(link.method, 'POST');
  assert.deepEqual(link.body, { check_id: c.vigie_check_id, account_ref: String(c.id) });
  assert.ok(link.seen, 'the link is sent once the dossier exists');
  assert.equal(calls.indexOf(link), calls.length - 1, 'the link is the last call');
});

test('typo: suggestion then kept', { skip }, async () => {
  const { box, ip } = fresh();
  const typed = `${box}@gmial.com`;
  reply = () => answer('review', [['email_domain_typo', 'email', 'review', 'gmail.com']]);
  const mails = sent.length;
  const r = await diag.submitScreen(undefined, 'profile', profile(box, { P4: typed }), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: { P4: 'email_typo' }, suggestion: 'gmail.com', keepable: true });
  assert.equal(sent.length, mails, 'no code yet');
  const kept = await diag.submitScreen(undefined, 'profile', profile(box, { P4: typed }), 'fr', ip, false, typed);
  assert.deepEqual(kept, { ok: false, errors: {}, fatal: 'code_needed' });
  assert.equal(sent.at(-1).to, typed);
  const done = await diag.completeProfileWithCode(typed, lastCode(), ip, false);
  assert.equal((await row(done.candidateId)).vigie_verdict, 'review', 'the kept typo follows its verdict');
});

test('fixed line: a field error', { skip }, async () => {
  const { box, ip } = fresh();
  reply = () => answer('allow', [], { phone: { line_type: 'fixed_line' } });
  const mails = sent.length;
  const r = await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: { P3: 'invalid_whatsapp' } });
  assert.equal(sent.length, mails);
});

test('a number Vigie cannot be asked about (no country code) is a field error, and Vigie is not called', { skip }, async () => {
  const { box, ip } = fresh();
  const r = await diag.submitScreen(undefined, 'profile', profile(box, { P3: '612 345 678' }), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: { P3: 'invalid_phone' } });
  assert.equal(calls.length, 0);
});

test('Vigie down: the code is sent, the dossier is unverified', { skip }, async () => {
  const { box, ip } = fresh();
  reply = down;
  const r = await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: {}, fatal: 'code_needed' });
  const done = await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  const c = await row(done.candidateId);
  assert.equal(c.vigie_verdict, null); assert.equal(c.vigie_check_id, null);
  assert.equal(links().length, 0, 'no link without a check');
});

test('number change: re-checked with account_ref', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  assert.equal((await row(c.id)).vigie_verdict, 'allow');
  calls = [];
  reply = () => answer('review', [['phone_voip', 'phone', 'review'], ['ip_vpn', 'ip', 'review']]);
  const mails = sent.length;
  const r = await diag.submitScreen(c, 'profile', profile(box, { P3: '+237 699 112 233' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sent.length, mails, 'same address: no code');
  assert.equal(checks().length, 1);
  assert.equal(checks()[0].body.account_ref, String(c.id));
  assert.equal(checks()[0].body.phone, '+237699112233');
  const after = await row(c.id);
  assert.equal(after.whatsapp, '+237 699 112 233');
  assert.equal(after.vigie_verdict, 'review');
  assert.deepEqual(after.vigie_reasons, [{ code: 'phone_voip', field: 'phone' }], 'only the changed field counts');
  assert.equal(links().length, 1);
  const [link] = links();
  assert.deepEqual(link.body, { check_id: after.vigie_check_id, account_ref: String(c.id) });
  assert.equal(link.seen.vigie_check_id, after.vigie_check_id, 'linked after the transaction committed');
  assert.equal(link.seen.whatsapp, '+237 699 112 233');
});

test('a name change is re-checked too', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  calls = [];
  const r = await diag.submitScreen(c, 'profile', profile(box, { P1: 'Awa Renommée' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(checks().length, 1); assert.equal(checks()[0].body.display_name, 'Awa Renommée');
  assert.equal(checks()[0].body.account_ref, String(c.id));
});

test('same number typed differently is not a change', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  calls = [];
  const r = await diag.submitScreen(c, 'profile', profile(box, { P3: '+237612345678' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls.length, 0);
});

test('name differing only by spaces is not a change', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  calls = [];
  const r = await diag.submitScreen(c, 'profile', profile(box, { P1: '  Awa Test ' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls.length, 0);
});

test('failed re-check keeps the stored verdict', { skip }, async () => {
  const { box, ip } = fresh();
  reply = () => answer('review', [['ip_vpn', 'ip', 'review']]);
  const c = await dossier(profile(box), ip);
  const stored = await row(c.id);
  assert.equal(stored.vigie_verdict, 'review');
  calls = []; reply = down;
  const next = `${box}nv@example.org`;
  const r = await diag.submitScreen(c, 'profile', profile(box, { P4: next }), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: {}, fatal: 'code_needed' });
  assert.equal(checks()[0].body.account_ref, String(c.id));
  const done = await diag.completeProfileWithCode(next, lastCode(), ip, false, c.id);
  assert.equal(done.ok, true, JSON.stringify(done));
  const after = await row(c.id);
  assert.equal(after.email, next);
  assert.equal(after.vigie_verdict, 'review'); assert.equal(after.vigie_check_id, stored.vigie_check_id);
  assert.equal(links().length, 0);
});

test('an email change accepted by Vigie: kept once the code is typed, then linked', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  calls = [];
  reply = () => answer('review', [['email_role_account', 'email', 'review'], ['ip_vpn', 'ip', 'review']]);
  const next = `${box}nv@example.org`;
  assert.equal((await diag.submitScreen(c, 'profile', profile(box, { P4: next }), 'fr', ip)).fatal, 'code_needed');
  assert.equal((await row(c.id)).vigie_verdict, 'allow', 'nothing changes before the code');
  const done = await diag.completeProfileWithCode(next, lastCode(), ip, false, c.id);
  assert.equal(done.ok, true, JSON.stringify(done));
  const after = await row(c.id);
  assert.equal(after.vigie_verdict, 'review');
  assert.deepEqual(after.vigie_reasons, [{ code: 'email_role_account', field: 'email' }]);
  assert.deepEqual(links().map((l) => l.body.account_ref), [String(c.id)]);
});

test('returning candidate is not her own duplicate', { skip }, async () => {
  const { box, ip } = fresh();
  const first = await dossier(profile(box), ip);
  await raw`update candidates set completed_at = now() at time zone 'utc', status = 'termine' where id = ${first.id}`;
  reply = () => answer('block', [['email_alias_of_existing_account', 'email', 'block'], ['phone_already_used', 'phone', 'block']]);
  const second = await dossier(profile(box, { P4: `${box}+deux@example.org`, P2: 'yaounde' }), ip, { startNew: true });
  assert.notEqual(second.id, first.id);
  const c = await row(second.id);
  assert.equal(c.vigie_verdict, 'allow'); assert.deepEqual(c.vigie_reasons, []);
});

test('the same number in another mailbox is still flagged', { skip }, async () => {
  const { box, ip } = fresh();
  await dossier(profile(box), ip);
  reply = () => answer('review', [['phone_already_used', 'phone', 'review']]);
  const other = await dossier(profile(`${box}x`), ip);
  assert.equal((await row(other.id)).vigie_verdict, 'review');
});

test('contact changes are rate limited before Vigie', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  calls = [];
  for (let i = 0; i < 5; i++) {
    const r = await diag.submitScreen(c, 'profile', profile(box, { P3: `+237 699 112 23${i}` }), 'fr', ip);
    assert.equal(r.ok, true, `change ${i + 1}: ${JSON.stringify(r)}`);
  }
  const sixth = await diag.submitScreen(c, 'profile', profile(box, { P3: '+237 699 112 239' }), 'fr', ip);
  assert.deepEqual(sixth, { ok: false, errors: {}, fatal: 'rate_limited' });
  assert.equal(checks().length, 5);
});

test('admin block rule refuses even when Vigie is down', { skip }, async () => {
  const { box, ip } = fresh();
  await raw`insert into email_domain_rules (domain, kind) values ('bloque-vf.org', 'block')`;
  domains.clearDomainRulesCache();
  reply = down;
  const mails = sent.length;
  const r = await diag.submitScreen(undefined, 'profile', profile(box, { P4: `${box}@bloque-vf.org` }), 'fr', ip);
  assert.deepEqual(r, { ok: false, errors: { P4: 'disposable_email' } });
  assert.equal(sent.length, mails);
  assert.equal(checks().length, 0, 'a blocked address is refused before Vigie is asked');
});

test('a blocked new address in a session: refused before Vigie and before the change allowance', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box), ip);
  await raw`insert into email_domain_rules (domain, kind) values ('bloque-session-vf.org', 'block')`;
  domains.clearDomainRulesCache();
  calls = [];
  for (let i = 0; i < 7; i++) {
    const r = await diag.submitScreen(c, 'profile', profile(box, { P4: `${box}@bloque-session-vf.org` }), 'fr', ip);
    assert.deepEqual(r, { ok: false, errors: { P4: 'disposable_email' } }, `try ${i + 1}`);
  }
  assert.equal(checks().length, 0);
  assert.equal((await diag.submitScreen(c, 'profile', profile(box, { P3: '+237 699 112 233' }), 'fr', ip)).ok, true, 'the allowance was not spent');
});

test('a number change on a dossier whose domain was blocked since is accepted', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await dossier(profile(box, { P4: `${box}@bloque-ensuite-vf.org` }), ip);
  await raw`insert into email_domain_rules (domain, kind) values ('bloque-ensuite-vf.org', 'block')`;
  domains.clearDomainRulesCache();
  calls = [];
  const r = await diag.submitScreen(c, 'profile', profile(box, { P4: `${box}@bloque-ensuite-vf.org`, P3: '+237 699 112 233' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(checks().length, 1, 'the number is still checked');
  assert.equal((await row(c.id)).whatsapp, '+237 699 112 233');
  const named = await diag.submitScreen(c, 'profile', profile(box, { P4: `${box}@bloque-ensuite-vf.org`, P3: '+237 699 112 233', P1: 'Awa Renommée' }), 'fr', ip);
  assert.equal(named.ok, true, JSON.stringify(named));
});

test('Vigie disabled: the code is sent and the dossier is unverified', { skip }, async () => {
  const { box, ip } = fresh();
  delete process.env.VIGIE_URL; delete process.env.VIGIE_API_KEY;
  const c = await dossier(profile(box), ip);
  assert.equal(calls.length, 0);
  assert.equal((await row(c.id)).vigie_verdict, null);
});

test('the route passes keepEmail through and answers a refusal with 409', { skip }, async () => {
  const { POST } = await import('../../src/app/api/diag/save/route.ts');
  const { box, ip } = fresh();
  const typed = `${box}@gmial.com`;
  const post = (body) => POST(new Request('http://localhost/api/diag/save', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) }));
  reply = () => answer('review', [['email_domain_typo', 'email', 'review', 'gmail.com']]);
  const first = await post({ screen: 'profile', values: profile(box, { P4: typed }) });
  assert.equal(first.status, 422);
  assert.deepEqual(await first.json(), { ok: false, errors: { P4: 'email_typo' }, suggestion: 'gmail.com', keepable: true });
  assert.equal((await post({ screen: 'profile', values: profile(box, { P4: typed }), keepEmail: 42 })).status, 422, 'not a string: ignored');
  assert.equal((await post({ screen: 'profile', values: profile(box, { P4: typed }), keepEmail: typed })).status, 202);
  reply = () => answer('block', [['ip_tor', 'ip', 'block']]);
  const refused = await post({ screen: 'profile', values: profile(`${box}b`) });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { ok: false, errors: {}, fatal: 'signup_refused' });
});

// ---- a re-check of some fields keeps what was said of the others (fix round 1) ---------------------------------------------
/** A dossier opened while Vigie flags her connection (ip_vpn): stored « à vérifier ». */
const flagged = async (box, ip) => {
  reply = () => answer('review', [['ip_vpn', 'ip', 'review']]);
  const c = await dossier(profile(box), ip);
  assert.deepEqual((await row(c.id)).vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }]);
  calls = []; reply = () => answer('allow');
  return c;
};

test('a name change answered allow keeps the earlier ip flag', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await flagged(box, ip);
  const r = await diag.submitScreen(c, 'profile', profile(box, { P1: 'Awa Renommée' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  const after = await row(c.id);
  assert.equal(after.vigie_verdict, 'review');
  assert.deepEqual(after.vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }]);
  assert.equal(after.vigie_check_id, checks()[0].out.check_id, 'the latest check is the one linked');
});

test('an email change through the code answered allow keeps the earlier ip flag', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await flagged(box, ip);
  const next = `${box}nv@example.org`;
  assert.equal((await diag.submitScreen(c, 'profile', profile(box, { P4: next }), 'fr', ip)).fatal, 'code_needed');
  const done = await diag.completeProfileWithCode(next, lastCode(), ip, false, c.id);
  assert.equal(done.ok, true, JSON.stringify(done));
  const after = await row(c.id);
  assert.equal(after.email, next);
  assert.equal(after.vigie_verdict, 'review');
  assert.deepEqual(after.vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }]);
});

test('a phone re-check that finds nothing lifts the earlier phone reason', { skip }, async () => {
  const { box, ip } = fresh();
  reply = () => answer('review', [['phone_voip', 'phone', 'review']]);
  const c = await dossier(profile(box), ip);
  reply = () => answer('allow');
  assert.equal((await diag.submitScreen(c, 'profile', profile(box, { P3: '+237 699 112 233' }), 'fr', ip)).ok, true);
  const after = await row(c.id);
  assert.equal(after.vigie_verdict, 'allow'); assert.deepEqual(after.vigie_reasons, []);
});

test('a cleared review stays cleared when the re-check adds nothing new, and is reset when it does', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await flagged(box, ip);
  const [coach] = await raw`insert into coaches (name, email) values ('Coach', ${`coach-${box}@example.org`}) returning id`;
  await (await import('../../src/lib/vigie-store.ts')).clearVigieReview(c.id, coach.id);
  assert.equal((await diag.submitScreen(c, 'profile', profile(box, { P1: 'Awa Renommée' }), 'fr', ip)).ok, true);
  let after = await row(c.id);
  assert.equal(after.vigie_verdict, 'review'); assert.ok(after.vigie_cleared_at, 'nothing new: the clearance holds');
  assert.equal(after.vigie_cleared_by, coach.id);
  reply = () => answer('review', [['phone_voip', 'phone', 'review']]);
  assert.equal((await diag.submitScreen(c, 'profile', profile(box, { P1: 'Awa Renommée', P3: '+237 699 112 233' }), 'fr', ip)).ok, true);
  after = await row(c.id);
  assert.deepEqual(after.vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }, { code: 'phone_voip', field: 'phone' }]);
  assert.equal(after.vigie_cleared_at, null, 'a new reason asks for a new look'); assert.equal(after.vigie_cleared_by, null);
});

// ---- the verdict of a code-confirmed profile is written with it (final review) ----------------------------------------------
test('a signed-out re-submit from a clean connection keeps her stored ip flag and its clearance', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await flagged(box, ip);
  const [coach] = await raw`insert into coaches (name, email) values ('Coach', ${`coach-rs-${box}@example.org`}) returning id`;
  await (await import('../../src/lib/vigie-store.ts')).clearVigieReview(c.id, coach.id);
  const clean = fresh().ip;
  assert.equal((await diag.submitScreen(undefined, 'profile', profile(box, { P2: 'yaounde' }), 'fr', clean)).fatal, 'code_needed');
  const done = await diag.completeProfileWithCode(`${box}@example.org`, lastCode(), clean, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.candidateId, c.id, 'her open dossier, not a new one');
  const after = await row(c.id);
  assert.equal(after.city, 'yaounde');
  assert.equal(after.vigie_verdict, 'review');
  assert.deepEqual(after.vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }], 'the earlier connection flag stays');
  assert.equal(after.vigie_check_id, checks()[0].out.check_id);
  assert.ok(after.vigie_cleared_at, 'nothing new: the clearance holds');
  assert.deepEqual(links().map((l) => l.body.account_ref), [String(c.id)]);
  assert.equal(links()[0].seen.vigie_check_id, after.vigie_check_id, 'linked after the commit');
});

test('a failure writing the verdict rolls back the profile it goes with', { skip }, async () => {
  await raw.unsafe(`create or replace function vf_boom() returns trigger language plpgsql as $$
    begin if new.vigie_check_id = 'chk_boom' then raise exception 'boom'; end if; return new; end $$`);
  await raw.unsafe('create trigger vf_boom before update on candidates for each row execute function vf_boom()');
  try {
    // a new dossier: nothing is created
    const { box, ip } = fresh();
    reply = () => ({ ...answer('allow'), check_id: 'chk_boom' });
    assert.equal((await diag.submitScreen(undefined, 'profile', profile(box), 'fr', ip)).fatal, 'code_needed');
    await assert.rejects(diag.completeProfileWithCode(`${box}@example.org`, lastCode(), ip, false), /boom/);
    assert.equal((await raw`select count(*)::int as n from candidates where email = ${`${box}@example.org`}`)[0].n, 0);
    // an email change: the address stays the old one
    const other = fresh();
    reply = () => answer('allow');
    const c = await dossier(profile(other.box), other.ip);
    calls = []; reply = () => ({ ...answer('allow'), check_id: 'chk_boom' });
    const next = `${other.box}nv@example.org`;
    assert.equal((await diag.submitScreen(c, 'profile', profile(other.box, { P4: next }), 'fr', other.ip)).fatal, 'code_needed');
    await assert.rejects(diag.completeProfileWithCode(next, lastCode(), other.ip, false, c.id), /boom/);
    const after = await row(c.id);
    assert.equal(after.email, `${other.box}@example.org`); assert.notEqual(after.vigie_check_id, 'chk_boom');
    assert.equal(links().length, 0, 'nothing linked');
  } finally {
    await raw.unsafe('drop trigger if exists vf_boom on candidates');
  }
});

test('a failed number-only re-check leaves the stored verdict untouched', { skip }, async () => {
  const { box, ip } = fresh();
  const c = await flagged(box, ip);
  const stored = await row(c.id);
  reply = down;
  const r = await diag.submitScreen(c, 'profile', profile(box, { P3: '+237 699 112 233' }), 'fr', ip);
  assert.equal(r.ok, true, JSON.stringify(r));
  const after = await row(c.id);
  assert.equal(after.whatsapp, '+237 699 112 233', 'the number is saved');
  for (const k of ['vigie_check_id', 'vigie_verdict', 'vigie_reasons', 'vigie_checked_at', 'vigie_cleared_at', 'vigie_cleared_by'])
    assert.deepEqual(after[k], stored[k], k);
  assert.equal(links().length, 0);
});
