// Candidate sign-in by email and code against a real Postgres: what opens, what is refused, switching dossiers. Run: npm run test:db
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
let access;
let codes;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_clogin_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  access = await import('../../src/lib/access.ts');
  codes = await import('../../src/lib/login-codes.ts');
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

const IP = '203.0.113.20';
const dossier = async (email, extra = '') => (await raw.unsafe(
  `insert into candidates (name, email, locale${extra ? ', completed_at' : ''}) values ('Awa', '${email}', 'fr'${extra ? `, ${extra}` : ''}) returning id`))[0].id;
const finished = "now() at time zone 'utc'";

test('requestAccess sends the code only (no link), for a known address; nothing for an unknown one', { skip }, async () => {
  const sent = [];
  access.setAccessSender(async (to, loc, code) => { sent.push({ to, loc, code }); });
  await dossier('r1@example.org');
  assert.deepEqual(await access.requestAccess('r1@example.org', IP), {});
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /^\d{6}$/);
  assert.equal(sent[0].to, 'r1@example.org');
  assert.deepEqual(await access.requestAccess('nobody-r1@example.org', IP), {});
  assert.equal(sent.length, 1, 'nothing sent for an unknown address');
});

test('unknown email and wrong code for a known email answer the same way', { skip }, async () => {
  await dossier('k1@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'k1@example.org' });
  const bad = code === '000000' ? '111111' : '000000';
  const known = await access.signInCandidate('k1@example.org', bad, IP);
  const unknown = await access.signInCandidate('nobody-k1@example.org', bad, IP);
  assert.deepEqual(known, { wrong: true });
  assert.deepEqual(unknown, known);
  assert.deepEqual(await access.signInCandidate('nobody-k1@example.org', code, IP), { wrong: true }, 'a code of another mailbox opens nothing');
});

test('right code: opens the unfinished dossier, else the most recent; email_verified_at set; others counted', { skip }, async () => {
  const done = await dossier('o1@example.org', finished);
  const open = await dossier('O1@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'o1@example.org' });
  const r = await access.signInCandidate('o1@example.org', code.slice(0, 3) + ' ' + code.slice(3), IP);
  assert.deepEqual(r, { ok: true, candidateId: open, next: '/interet', others: 1 });
  assert.notEqual((await raw`select email_verified_at from candidates where id = ${open}`)[0].email_verified_at, null);
  assert.deepEqual(await access.signInCandidate('o1@example.org', code, IP), { wrong: true }, 'a code works once');

  await raw`update candidates set completed_at = now() at time zone 'utc' where id = ${open}`;
  await raw`update candidates set created_at = created_at - interval '3 days' where id = ${done}`;
  const code2 = await codes.issueLoginCode({ purpose: 'candidate', email: 'o1@example.org' });
  assert.deepEqual(await access.signInCandidate('o1@example.org', code2, IP), { ok: true, candidateId: open, next: '/plan', others: 1 }, 'all finished: the most recent');

  const alone = await dossier('o2@example.org', finished);
  const code3 = await codes.issueLoginCode({ purpose: 'candidate', email: 'o2@example.org' });
  assert.deepEqual(await access.signInCandidate('o2@example.org', code3, IP), { ok: true, candidateId: alone, next: '/plan', others: 0 });
});

test('a valid code for a mailbox without dossier opens nothing', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'nodossier@example.org' });
  assert.deepEqual(await access.signInCandidate('nodossier@example.org', code, IP), { wrong: true });
});

const verifiedAt = async (id) => (await raw`select email_verified_at from candidates where id = ${id}`)[0].email_verified_at;

test('sessions carry the proof of the mailbox: only a code-opened session has it', { skip }, async () => {
  const sessions = await import('../../src/lib/sessions.ts');
  const id = await dossier('s1@example.org');
  const plain = await sessions.createSession({ subject: 'candidate', candidateId: id });
  const proven = await sessions.createSession({ subject: 'candidate', candidateId: id }, { mailboxProven: true });
  assert.equal((await sessions.readSession(plain)).mailboxProven, false);
  assert.equal((await sessions.readSession(proven)).mailboxProven, true);
});

test('a code-less dossier on someone else\'s mailbox gains nothing when the owner signs in later', { skip }, async () => {
  const x = await dossier('a@x.cm'); // made through the form, unproven session
  const y = await dossier('a@x.cm', finished); // the owner's dossier
  const cx = { id: x, email: 'a@x.cm' };
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a@x.cm' });
  const r = await access.signInCandidate('a@x.cm', code, IP);
  assert.equal(r.ok, true);
  // the owner's sign-in marked only the dossier it opened; X's unproven session still lists and switches nothing
  assert.deepEqual(await access.dossiersOfProven(cx, false), []);
  assert.equal(await access.switchDossier(x, y, false), false);
  // the same after the owner (proven) switches into X: X's other, unproven session is still refused
  assert.equal(await access.switchDossier(r.candidateId, r.candidateId === x ? y : x, true), true);
  assert.deepEqual(await access.dossiersOfProven(cx, false), []);
  assert.equal(await access.switchDossier(x, y, false), false);
});

test('sign-in marks only the dossier it opens as verified', { skip }, async () => {
  const done = await dossier('v1@example.org', finished);
  const open = await dossier('v1@example.org');
  const other = await dossier('v2@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'v1@example.org' });
  assert.equal((await access.signInCandidate('v1@example.org', code, IP)).candidateId, open);
  assert.notEqual(await verifiedAt(open), null);
  assert.equal(await verifiedAt(done), null);
  assert.equal(await verifiedAt(other), null);
});

test('a proven session lists and switches within its mailbox, and the destination is marked verified', { skip }, async () => {
  const a1 = await dossier('p@x.cm');
  const a2 = await dossier('P+2@x.cm', finished);
  const b1 = await dossier('q@x.cm');
  assert.equal((await access.dossiersOfProven({ id: a1, email: 'p@x.cm' }, true)).length, 2);
  assert.equal(await verifiedAt(a2), null);
  assert.equal(await access.switchDossier(a1, a2, true), true);
  assert.notEqual(await verifiedAt(a2), null);
  assert.equal(await access.switchDossier(a1, a1, true), true);
  assert.equal(await access.switchDossier(a1, b1, true), false);
  assert.equal(await access.switchDossier(b1, a2, true), false);
  assert.equal(await access.switchDossier(a1, 999999999, true), false);
  assert.equal(await access.switchDossier(a1, a2, false), false, 'unproven');
});

test('end to end: the session a correct code opens is proven and lists the sibling dossier', { skip }, async () => {
  const sessions = await import('../../src/lib/sessions.ts');
  const done = await dossier('e2e@example.org', finished);
  const open = await dossier('e2e@example.org');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'e2e@example.org' });
  const r = await access.signInCandidate('e2e@example.org', code, IP);
  assert.equal(r.candidateId, open);
  // what POST /api/acces/code does with the result
  const key = await sessions.createSession({ subject: 'candidate', candidateId: r.candidateId }, { mailboxProven: true });
  const s = await sessions.readSession(key);
  assert.equal(s.mailboxProven, true);
  assert.deepEqual((await access.dossiersOfProven({ id: s.candidateId, email: 'e2e@example.org' }, s.mailboxProven)).map((x) => x.id).sort(), [done, open].sort());
  assert.equal(await access.switchDossier(s.candidateId, done, s.mailboxProven), true);
  const unproven = await sessions.readSession(await sessions.createSession({ subject: 'candidate', candidateId: open }));
  assert.equal(unproven.mailboxProven, false);
});

test('the real code emails, as written to email_log, keep no six-digit code (fr and en, candidate and coach)', { skip }, async () => {
  delete process.env.RESEND_API_KEY; // recorded only, never sent
  const mail = await import('../../src/lib/mail.ts');
  for (const who of ['candidate', 'coach']) {
    for (const loc of ['fr', 'en']) {
      const code = String(crypto.randomInt(100000, 1_000_000));
      const built = mail.loginCodeEmail(code, loc, who);
      assert.ok(built.subject.includes(code) && built.text.includes(code), `${who}/${loc}: the email itself carries the code`);
      const to = `mask-${who}-${loc}@example.org`;
      await mail.sendMail({ ...built, to, kind: who === 'coach' ? 'coach_code' : 'candidate_code' });
      const [row] = await raw`select subject, body_text from email_log where to_addr = ${to}`;
      assert.ok(row, `${who}/${loc}: logged`);
      assert.doesNotMatch(row.subject, /\d{6}/, `${who}/${loc}: subject`);
      assert.doesNotMatch(row.body_text, /\d{6}/, `${who}/${loc}: body`);
      assert.match(row.subject + row.body_text, /••••••/, `${who}/${loc}: the code is masked, the rest is kept`);
    }
  }
});
