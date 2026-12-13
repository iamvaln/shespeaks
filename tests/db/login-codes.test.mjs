// One-time login codes against a real Postgres: single use, 5 tries, expiry, purpose and mailbox. Run: npm run test:db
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
let codes;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_codes_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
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


const IP = '203.0.113.7';
const other = (c) => String((Number(c) + 1) % 1_000_000).padStart(6, '0');
const expire = (mailbox) => raw.unsafe(`update login_codes set expires_at = (now() at time zone 'utc') - interval '1 minute' where mailbox = '${mailbox}'`);

test('issue then verify: ok with payload, then single use', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a1@example.org', payload: { name: 'Ada', n: 2 } });
  assert.match(code, /^\d{6}$/);
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a1@example.org', code, ip: IP }), { ok: true, payload: { name: 'Ada', n: 2 } });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a1@example.org', code, ip: IP }), { wrong: true });
});

test('a new code voids the previous one', { skip }, async () => {
  const first = await codes.issueLoginCode({ purpose: 'coach', email: 'a2@example.org' });
  let second = await codes.issueLoginCode({ purpose: 'coach', email: 'a2@example.org' });
  while (second === first) second = await codes.issueLoginCode({ purpose: 'coach', email: 'a2@example.org' });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'coach', email: 'a2@example.org', code: first, ip: IP }), { wrong: true });
  const r = await codes.verifyLoginCode({ purpose: 'coach', email: 'a2@example.org', code: second, ip: IP });
  assert.equal(r.ok, true);
});

test('five wrong tries void the code, even for the right one', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a3@example.org' });
  for (let i = 0; i < codes.CODE_MAX_TRIES; i++) assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a3@example.org', code: other(code), ip: IP }), { wrong: true });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a3@example.org', code, ip: IP }), { wrong: true });
});

test('an expired code is wrong', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a4@example.org' });
  await expire('a4@example.org');
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a4@example.org', code, ip: IP }), { wrong: true });
});

test('purpose and mailbox must match', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'coach', email: 'a5@example.org' });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a5@example.org', code, ip: IP }), { wrong: true });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'coach', email: 'a6@example.org', code, ip: IP }), { wrong: true });
  assert.equal((await codes.verifyLoginCode({ purpose: 'coach', email: 'a5@example.org', code, ip: IP })).ok, true);
});

test('same mailbox by the Gmail rules', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'Jane.Doe+x@gmail.com' });
  assert.equal((await codes.verifyLoginCode({ purpose: 'candidate', email: 'janedoe@gmail.com', code, ip: IP })).ok, true);
});

test('the code is stored as a keyed hash, never in clear', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a7@example.org' });
  const [r] = await raw`select code_hash, mailbox from login_codes where mailbox = 'a7@example.org'`;
  assert.notEqual(r.code_hash, code);
  assert.equal(r.code_hash, codes.codeHash('candidate', 'a7@example.org', code));
  assert.match(r.code_hash, /^[0-9a-f]{64}$/);
});

test('malformed codes are wrong; spaces are ignored', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'a8@example.org' });
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'a8@example.org', code: 'abc', ip: IP }), { wrong: true });
  assert.equal((await codes.verifyLoginCode({ purpose: 'candidate', email: 'a8@example.org', code: `${code.slice(0, 3)} ${code.slice(3)}`, ip: IP })).ok, true);
});

test('too many tries from one address are slowed down', { skip }, async () => {
  let last;
  // a new mailbox every time: the per-mailbox ceiling on wrong tries must not be what answers here
  for (let i = 0; i < 22; i++) last = await codes.verifyLoginCode({ purpose: 'candidate', email: `a9-${i}@example.org`, code: '000000', ip: '198.51.100.9' });
  assert.ok('retryAfterSec' in last);
});

test('concurrent wrong tries from many addresses use up the five tries; the right code then fails', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'b1@example.org' });
  const wrong = other(code);
  // eight, not more: the ninth try below must still be under the mailbox's ceiling of ten wrong tries an hour
  const rs = await Promise.all(Array.from({ length: 8 }, (_, n) => codes.verifyLoginCode({ purpose: 'candidate', email: 'b1@example.org', code: wrong, ip: `192.0.2.${n + 10}` })));
  assert.ok(rs.every((r) => r.wrong));
  assert.deepEqual(await codes.verifyLoginCode({ purpose: 'candidate', email: 'b1@example.org', code, ip: '192.0.2.99' }), { wrong: true });
});

test('concurrent tries with the right code open it once at most', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'coach', email: 'b2@example.org' });
  const rs = await Promise.all(Array.from({ length: 6 }, (_, n) => codes.verifyLoginCode({ purpose: 'coach', email: 'b2@example.org', code, ip: `192.0.2.${n + 100}` })));
  assert.equal(rs.filter((r) => r.ok).length, 1);
});

const payloadOf = async (mailbox) => (await raw`select payload, used_at from login_codes where mailbox = ${mailbox} order by id`);

test('the pending payload is cleared when the code is used, voided by a new one, or spent by five wrong tries', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'p1@example.org', payload: { answers: { P1: 'Ada' } } });
  assert.deepEqual((await payloadOf('p1@example.org'))[0].payload, { answers: { P1: 'Ada' } });
  assert.equal((await codes.verifyLoginCode({ purpose: 'candidate', email: 'p1@example.org', code, ip: IP })).ok, true);
  assert.equal((await payloadOf('p1@example.org'))[0].payload, null, 'used: answers gone');

  await codes.issueLoginCode({ purpose: 'candidate', email: 'p2@example.org', payload: { answers: { P1: 'Bea' } } });
  await codes.issueLoginCode({ purpose: 'candidate', email: 'p2@example.org', payload: { answers: { P1: 'Bea 2' } } });
  const rows = await payloadOf('p2@example.org');
  assert.equal(rows[0].payload, null, 'voided by the newer code: answers gone');
  assert.deepEqual(rows[1].payload, { answers: { P1: 'Bea 2' } });

  const c3 = await codes.issueLoginCode({ purpose: 'candidate', email: 'p3@example.org', payload: { answers: { P1: 'Cleo' } } });
  for (let i = 0; i < codes.CODE_MAX_TRIES; i++) await codes.verifyLoginCode({ purpose: 'candidate', email: 'p3@example.org', code: other(c3), ip: IP });
  assert.equal((await payloadOf('p3@example.org'))[0].payload, null, 'five wrong tries: answers gone');
});

test('a code kept for a choice stays usable, its payload with it', { skip }, async () => {
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'p4@example.org', payload: { answers: { P1: 'Dia' } } });
  const kept = await codes.verifyLoginCode({ purpose: 'candidate', email: 'p4@example.org', code, ip: '203.0.113.99', keep: async () => true });
  assert.deepEqual(kept, { ok: true, payload: { answers: { P1: 'Dia' } } });
  assert.equal((await codes.verifyLoginCode({ purpose: 'candidate', email: 'p4@example.org', code, ip: '203.0.113.99' })).ok, true);
  assert.equal((await payloadOf('p4@example.org'))[0].payload, null);
});

test('issuing a code deletes the rows that expired more than 24 hours ago', { skip }, async () => {
  await codes.issueLoginCode({ purpose: 'candidate', email: 'p5@example.org', payload: { answers: { P1: 'Eve' } } });
  await raw`update login_codes set expires_at = (now() at time zone 'utc') - interval '25 hours' where mailbox = 'p5@example.org'`;
  await codes.issueLoginCode({ purpose: 'candidate', email: 'p6@example.org' });
  assert.equal((await payloadOf('p5@example.org')).length, 0, 'old row deleted');
  await codes.issueLoginCode({ purpose: 'candidate', email: 'p7@example.org', payload: { a: 1 } });
  await raw`update login_codes set expires_at = (now() at time zone 'utc') - interval '2 hours' where mailbox = 'p7@example.org'`;
  await codes.issueLoginCode({ purpose: 'candidate', email: 'p6@example.org' });
  assert.equal((await payloadOf('p7@example.org')).length, 1, 'a row expired two hours ago is kept');
});

// ---- per-mailbox ceiling on wrong tries: six digits against a few IPs and a code reissued every five tries -------------------
let ipN = 0;
const freshIp = () => `198.18.${Math.floor(ipN / 250)}.${1 + (ipN++ % 250)}`; // a new client address for every try
const tryCode = (purpose, email, code) => codes.verifyLoginCode({ purpose, email, code, ip: freshIp() });
const ageFailures = (minutes) => raw.unsafe(`update rate_limit_hits set at = at - interval '${minutes} minutes' where bucket like 'code-fail:%'`);

test('ten wrong tries an hour per mailbox, from any address; the eleventh waits, even with the right code', { skip }, async () => {
  for (let i = 0; i < 10; i++) {
    const code = await codes.issueLoginCode({ purpose: 'coach', email: 'f1@example.org' }); // a new code each time: the five tries per code are not what stops it
    assert.deepEqual(await tryCode('coach', 'f1@example.org', other(code)), { wrong: true }, `wrong try ${i + 1}`);
  }
  const code = await codes.issueLoginCode({ purpose: 'coach', email: 'f1@example.org' });
  const limited = await tryCode('coach', 'f1@example.org', code);
  assert.ok(limited.retryAfterSec > 0 && limited.retryAfterSec <= 3600, JSON.stringify(limited));
  const [row] = await raw`select attempts, used_at from login_codes where mailbox = 'f1@example.org' and used_at is null`;
  assert.equal(row.attempts, 0, 'refused before the code is compared: it is not even spent');
  assert.equal((await tryCode('coach', 'F1@Example.org', code)).retryAfterSec > 0, true, 'the same mailbox, however it is typed');
  const elsewhere = await codes.issueLoginCode({ purpose: 'coach', email: 'f2@example.org' });
  assert.equal((await tryCode('coach', 'f2@example.org', elsewhere)).ok, true, 'another mailbox is not affected');
});

test('an unknown address is limited the same way: the ceiling tells nothing about who has an account', { skip }, async () => {
  for (let i = 0; i < 10; i++) assert.deepEqual(await tryCode('candidate', 'nobody-f3@example.org', '123456'), { wrong: true });
  assert.ok((await tryCode('candidate', 'nobody-f3@example.org', '123456')).retryAfterSec > 0);
});

test('a right code does not count as a wrong try', { skip }, async () => {
  for (let i = 0; i < 9; i++) await tryCode('candidate', 'f4@example.org', '000000');
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'f4@example.org' });
  assert.equal((await tryCode('candidate', 'f4@example.org', code)).ok, true, 'the ninth wrong try is still under the ceiling');
  assert.deepEqual(await tryCode('candidate', 'f4@example.org', '000000'), { wrong: true }, 'the tenth wrong try is allowed');
  assert.ok((await tryCode('candidate', 'f4@example.org', '000000')).retryAfterSec > 0, 'the eleventh is not');
});

test('thirty wrong tries a day per mailbox, even spread over the hours', { skip }, async () => {
  for (let h = 0; h < 3; h++) {
    for (let i = 0; i < 10; i++) assert.deepEqual(await tryCode('candidate', 'f5@example.org', '000000'), { wrong: true }, `hour ${h}, try ${i + 1}`);
    await ageFailures(61);
  }
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'f5@example.org' });
  const limited = await tryCode('candidate', 'f5@example.org', code);
  assert.ok(limited.retryAfterSec > 3600, JSON.stringify(limited));
});

test('the ceiling keys are opaque: no address, no mailbox', { skip }, async () => {
  const rows = await raw`select distinct key from rate_limit_hits where bucket like 'code-fail:%'`;
  assert.ok(rows.length > 0);
  for (const r of rows) assert.match(r.key, /^[0-9a-f]{32}$/);
});

test('malformed codes do not use up the mailbox ceiling (they guess nothing)', { skip }, async () => {
  for (const bad of ['abc', '12345', '1234567', '12-456', '', 'abcdef', '00000a', '9', '١٢٣٤٥٦', '12345x', 'x', '0000000']) {
    assert.deepEqual(await tryCode('candidate', 'f6@example.org', bad), { wrong: true }, JSON.stringify(bad));
  }
  const code = await codes.issueLoginCode({ purpose: 'candidate', email: 'f6@example.org' });
  assert.equal((await tryCode('candidate', 'f6@example.org', code)).ok, true, 'twelve malformed codes later, the right code still works');
});
