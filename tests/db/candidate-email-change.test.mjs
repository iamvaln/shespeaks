// An admin fixes a candidate's email: the new address must be verified again and her sessions end. Run: npm run test:db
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
let dbName = ''; let data; let sessions; let raw;
const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
const REFUSED = 'Utilise une adresse email que tu consultes durablement.';

before(async () => {
  if (!admin) return;
  dbName = `ss_ece_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url; process.env.SESSION_SECRET = 'test-secret';
  data = await import('../../src/lib/data.ts');
  sessions = await import('../../src/lib/sessions.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
});
after(async () => {
  if (!admin) return;
  await raw?.end(); await (await import('../../src/lib/db.ts')).sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
});

async function dossier(email = 'awa@example.org') {
  const c = await data.createCandidate('fr');
  await raw`update candidates set email = ${email}, email_verified_at = now() at time zone 'utc' where id = ${c.id}`;
  const key = await sessions.createSession({ subject: 'candidate', candidateId: c.id }, { mailboxProven: true });
  return { id: c.id, key };
}
const row = async (id) => (await raw`select email, email_verified_at from candidates where id = ${id}`)[0];

test('a corrected address is stored normalised, must be verified again, and ends her sessions', { skip }, async () => {
  const { id, key } = await dossier();
  assert.ok(await sessions.readSession(key));
  assert.deepEqual(await data.changeCandidateEmail(id, '  Awa.New@Example.org '), { ok: true, changed: true });
  const r = await row(id);
  assert.equal(r.email, 'awa.new@example.org');
  assert.equal(r.email_verified_at, null);
  assert.equal(await sessions.readSession(key), null);
});

test('a domain blocked by an admin rule is refused and nothing changes', { skip }, async () => {
  const { id, key } = await dossier();
  await raw`insert into email_domain_rules (domain, kind) values ('blocked.example', 'block') on conflict do nothing`;
  (await import('../../src/lib/email-domains.ts')).clearDomainRulesCache();
  assert.deepEqual(await data.changeCandidateEmail(id, 'x@blocked.example'), { ok: false, msg: REFUSED });
  const r = await row(id);
  assert.equal(r.email, 'awa@example.org'); assert.ok(r.email_verified_at);
  assert.ok(await sessions.readSession(key));
});

test('a malformed address is refused and nothing changes', { skip }, async () => {
  const { id, key } = await dossier();
  assert.deepEqual(await data.changeCandidateEmail(id, 'pas-un-email'), { ok: false, msg: "Cette adresse email n'est pas valide." });
  assert.equal((await row(id)).email, 'awa@example.org');
  assert.ok(await sessions.readSession(key));
});

test('the same address (case and spaces aside) is a no-op: still verified, session kept', { skip }, async () => {
  const { id, key } = await dossier();
  const before = await row(id);
  assert.deepEqual(await data.changeCandidateEmail(id, ' AWA@example.org '), { ok: true, changed: false });
  const after = await row(id);
  assert.equal(after.email, 'awa@example.org');
  assert.deepEqual(after.email_verified_at, before.email_verified_at);
  assert.ok(await sessions.readSession(key));
});

test('only that dossier changes when two share an address', { skip }, async () => {
  const a = await dossier('shared@example.org'); const b = await dossier('shared@example.org');
  assert.deepEqual(await data.changeCandidateEmail(a.id, 'other@example.org'), { ok: true, changed: true });
  assert.equal((await row(b.id)).email, 'shared@example.org');
  assert.ok((await row(b.id)).email_verified_at);
  assert.ok(await sessions.readSession(b.key));
});

test('the P4 answer follows, so a later profile save keeps the corrected address and sends no code', { skip }, async () => {
  const diag = await import('../../src/lib/diagnostic.ts');
  await raw`insert into devfest_events (city, name, event_date) values ('douala', 'Douala', (now() + interval '60 days')::date)`;
  const { id } = await dossier('old@example.org');
  await data.setAnswers(id, { P1: 'Awa Test', P2: 'douala', P3: '+237 612 345 678', P4: 'old@example.org', P6: 'étudiante', P7: '1-3' });
  await raw`update candidates set status='en_cours' where id = ${id}`;
  await data.changeCandidateEmail(id, 'new@example.org');
  assert.equal((await data.getAnswers(id)).P4, 'new@example.org');
  const key = await sessions.createSession({ subject: 'candidate', candidateId: id }, { mailboxProven: true });
  const r = await diag.submitScreen(await data.getCandidate(id), 'profile', { ...(await data.getAnswers(id)) }, 'fr', '198.51.100.201');
  assert.equal(r.fatal, undefined, JSON.stringify(r));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await row(id)).email, 'new@example.org');
  assert.ok(key);
});
