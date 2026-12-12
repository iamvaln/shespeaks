// Rate limiter (coach login) against a real Postgres. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import postgres from 'postgres';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';
import { mailboxKey } from '../../src/lib/contact.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = '';
let rl;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_rl_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  process.env.SESSION_SECRET = 'test-secret';
  rl = await import('../../src/lib/ratelimit.ts');
  raw = postgres(url, { max: 2, onnotice: () => {}, types: { ts: { to: 1114, from: [1114], serialize: (x) => String(x), parse: (x) => x.slice(0, 19) } } });
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

const rows = async (bucket, key) => (await raw`select count(*)::int as n from rate_limit_hits where bucket=${bucket} and key=${key}`)[0].n;

test('allows up to the limit, then refuses with a retry delay, and a refused hit is not recorded', { skip }, async () => {
  const l = { bucket: 't1', key: 'k', max: 3, windowSec: 600 };
  for (let i = 0; i < 3; i++) assert.equal((await rl.hit(l)).ok, true, `hit ${i + 1}`);
  const blocked = await rl.hit(l);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec > 0 && blocked.retryAfterSec <= 600, `retryAfterSec ${blocked.retryAfterSec}`);
  assert.equal(await rows('t1', 'k'), 3);
  assert.equal((await rl.hit(l)).ok, false, 'still refused, and the window does not slide forward while refused');
  assert.equal(await rows('t1', 'k'), 3);
});

test('keys and buckets are independent', { skip }, async () => {
  const a = { bucket: 't2', key: 'a', max: 1, windowSec: 600 };
  assert.equal((await rl.hit(a)).ok, true);
  assert.equal((await rl.hit(a)).ok, false);
  assert.equal((await rl.hit({ ...a, key: 'b' })).ok, true, 'another key');
  assert.equal((await rl.hit({ ...a, bucket: 't2-other' })).ok, true, 'another bucket');
});

test('hits older than the window stop counting, and the retry delay follows the oldest hit', { skip }, async () => {
  await raw`insert into rate_limit_hits (bucket,key,at) select 't3','k',(now() at time zone 'utc') - interval '11 minutes' from generate_series(1,3)`;
  const l = { bucket: 't3', key: 'k', max: 3, windowSec: 600 };
  assert.equal((await rl.hit(l)).ok, true, 'expired hits are ignored');
  assert.equal(await rows('t3', 'k'), 1, 'and removed');

  await raw`insert into rate_limit_hits (bucket,key,at) select 't3b','k',(now() at time zone 'utc') - interval '9 minutes' from generate_series(1,3)`;
  const blocked = await rl.hit({ bucket: 't3b', key: 'k', max: 3, windowSec: 600 });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec >= 55 && blocked.retryAfterSec <= 61, `about a minute left, got ${blocked.retryAfterSec}`);
});

test('parallel requests cannot slip past the limit together', { skip }, async () => {
  const l = { bucket: 't4', key: 'k', max: 5, windowSec: 600 };
  const results = await Promise.all(Array.from({ length: 25 }, () => rl.hit(l)));
  assert.equal(results.filter((r) => r.ok).length, 5);
  assert.equal(await rows('t4', 'k'), 5);
});

test('coach login: 5 requests per email whether or not it is a coach, 10 per IP whatever the email', { skip }, async () => {
  const ip = '203.0.113.7';
  for (let i = 0; i < 5; i++) assert.equal((await rl.checkLoginRate(ip, 'nobody@example.com')).ok, true, `unknown address, request ${i + 1}`);
  const sixth = await rl.checkLoginRate(ip, 'nobody@example.com');
  assert.equal(sixth.ok, false, 'an address that is not a coach is limited exactly like one that is');
  assert.ok(sixth.retryAfterSec > 0);
  // 5 of this IP's 10 requests are used up; the refused one still counted for the IP
  for (let i = 0; i < 4; i++) assert.equal((await rl.checkLoginRate(ip, `other${i}@example.com`)).ok, true, `other address ${i}`);
  const eleventh = await rl.checkLoginRate(ip, 'fresh@example.com');
  assert.equal(eleventh.ok, false, 'IP limit reached even for an address never used before');
  assert.equal((await rl.checkLoginRate('203.0.113.8', 'fresh@example.com')).ok, true, 'another IP is not affected');
  assert.equal((await rl.checkLoginRate('203.0.113.9', 'nobody@example.com')).ok, false, 'the email limit follows the address across IPs');
});

test('keys are opaque and the client IP comes from the platform headers', { skip }, async () => {
  const k = rl.rateKey('203.0.113.7');
  assert.match(k, /^[0-9a-f]{32}$/);
  assert.equal(k, rl.rateKey('203.0.113.7'));
  assert.notEqual(k, rl.rateKey('203.0.113.8'));
  await rl.checkLoginRate('203.0.113.99', 'someone@example.com'); // own rows: this test must also pass when run alone
  const stored = await raw`select key from rate_limit_hits where bucket in ('login:ip','login:email')`;
  assert.ok(stored.length >= 2);
  for (const r of stored) assert.ok(!/203\.0\.113|example\.com/.test(r.key), 'no raw IP or email stored');
  assert.equal(rl.requestIp(new Headers({ 'x-real-ip': '1.1.1.1', 'x-forwarded-for': '9.9.9.9, 2.2.2.2' })), '2.2.2.2');
  assert.equal(rl.requestIp(new Headers({ 'x-forwarded-for': '9.9.9.9, 2.2.2.2' })), '2.2.2.2');
  assert.equal(rl.requestIp(new Headers()), 'unknown');
});

test('candidate creation: 3 per mailbox and hour; +tags and Gmail dots are the same mailbox; dots elsewhere are not', { skip }, async () => {
  for (const e of ['ada.lovelace@gmail.com', 'AdaLovelace+club@Gmail.com', 'a.d.a.lovelace@googlemail.com']) assert.equal((await rl.checkCreateEmail(e)).ok, true, e);
  const refused = await rl.checkCreateEmail('adalovelace@gmail.com');
  assert.equal(refused.ok, false, 'the fourth start for the same mailbox is refused');
  assert.ok(refused.retryAfterSec > 0 && refused.retryAfterSec <= rl.CREATE_WINDOW_SEC);
  assert.equal((await rl.checkCreateEmail('grace@gmail.com')).ok, true, 'another mailbox is not affected');
  for (let i = 0; i < rl.CREATE_MAX_PER_EMAIL; i++) assert.equal((await rl.checkCreateEmail(i % 2 ? 'a.b@example.org' : 'A.B+x@example.org')).ok, true);
  assert.equal((await rl.checkCreateEmail('ab@example.org')).ok, true, 'a.b and ab are two mailboxes outside Gmail');
});

test('candidate creation: 30 attempts per address and hour, then refused; another address is not affected', { skip }, async () => {
  for (let i = 0; i < rl.CREATE_MAX_PER_IP; i++) assert.equal((await rl.checkCreateIp('203.0.113.9')).ok, true, `attempt ${i + 1}`);
  assert.equal((await rl.checkCreateIp('203.0.113.9')).ok, false);
  assert.equal((await rl.checkCreateIp('203.0.113.10')).ok, true);
});

test('the policies are the ones documented', { skip }, () => {
  assert.equal(rl.CREATE_WINDOW_SEC, 3600);
  assert.equal(rl.CREATE_MAX_PER_IP, 30);
  assert.equal(rl.CREATE_MAX_PER_EMAIL, 3);
  assert.equal(rl.CODE_FAIL_MAX_PER_HOUR, 10);
  assert.equal(rl.CODE_FAIL_MAX_PER_DAY, 30);
});

test('candidate creation: hits age out of the one-hour window, and the delay follows the oldest hit', { skip }, async () => {
  const email = 'ageing@example.org';
  const key = rl.rateKey(mailboxKey(email));
  for (let i = 0; i < 3; i++) await raw`insert into rate_limit_hits (bucket, key, at) values ('create:email', ${key}, (now() at time zone 'utc') - interval '59 minutes')`;
  const refused = await rl.checkCreateEmail(email);
  assert.equal(refused.ok, false, 'three hits 59 minutes old still count');
  assert.ok(refused.retryAfterSec >= 30 && refused.retryAfterSec <= 90, `about a minute left, got ${refused.retryAfterSec}s`);
  const other = 'ageing-old@example.org';
  const otherKey = rl.rateKey(mailboxKey(other));
  for (let i = 0; i < 3; i++) await raw`insert into rate_limit_hits (bucket, key, at) values ('create:email', ${otherKey}, (now() at time zone 'utc') - interval '61 minutes')`;
  assert.equal((await rl.checkCreateEmail(other)).ok, true, 'hits older than an hour no longer count');
});

test('creation limits store opaque keys: no address, no mailbox', { skip }, async () => {
  await rl.checkCreateEmail('opaque.person@example.org');
  await rl.checkCreateIp('203.0.113.77');
  await rl.checkCreateIp('2001:db8:aaaa:bbbb::1');
  const keys = (await raw`select key from rate_limit_hits where bucket like 'create:%'`).map((r) => r.key);
  assert.ok(keys.length > 0);
  for (const k of keys) assert.match(k, /^[0-9a-f]{32}$/, 'a 32-character digest');
});

test('IPv6 addresses count per /64; IPv4 and IPv4-mapped addresses per address', { skip }, () => {
  assert.equal(rl.ipBucket('203.0.113.9'), '203.0.113.9');
  assert.equal(rl.ipBucket('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(rl.ipBucket('2001:db8:1:2::1'), rl.ipBucket('2001:db8:1:2:ffff:ffff:ffff:ffff'), 'same /64');
  assert.equal(rl.ipBucket('2001:DB8:1:2::1'), rl.ipBucket('[2001:db8:1:2::9]'), 'case and brackets');
  assert.equal(rl.ipBucket('fe80::1%eth0'), rl.ipBucket('fe80::2'), 'zone ids are dropped');
  assert.notEqual(rl.ipBucket('2001:db8:1:2::1'), rl.ipBucket('2001:db8:1:3::1'), 'another /64');
  assert.notEqual(rl.ipBucket('2001:db8:1:2::1'), rl.ipBucket('2001:db8:1::1'), 'not confused by the :: expansion');
  assert.equal(rl.ipBucket('unknown'), 'unknown');
});

test('IPv6: a client rotating inside its /64 shares one counter', { skip }, async () => {
  for (let i = 0; i < rl.CREATE_MAX_PER_IP; i++) assert.equal((await rl.checkCreateIp(`2001:db8:55:66::${(i + 1).toString(16)}`)).ok, true);
  assert.equal((await rl.checkCreateIp('2001:db8:55:66:dead:beef::1')).ok, false, 'a new address in the same /64 is refused');
  assert.equal((await rl.checkCreateIp('2001:db8:55:67::1')).ok, true, 'another /64 is not');
});

test('address changes: 5 per candidate and day, 20 per address and hour, each with its own counters', { skip }, async () => {
  for (let i = 0; i < rl.CHANGE_MAX_PER_CANDIDATE; i++) assert.equal((await rl.checkChangeRate('203.0.113.201', 9001)).ok, true, `change ${i + 1}`);
  const refused = await rl.checkChangeRate('203.0.113.201', 9001);
  assert.equal(refused.ok, false, 'the sixth change of one candidate is refused');
  assert.ok(refused.retryAfterSec > 3600, 'the candidate budget is per day');
  assert.equal((await rl.checkChangeRate('203.0.113.201', 9002)).ok, true, 'another candidate is not affected');
  // twenty candidates from one address (one change each), then the twenty-first is refused whoever she is
  for (let i = 0; i < rl.CHANGE_MAX_PER_IP - 1; i++) assert.equal((await rl.checkChangeRate('198.51.100.77', 9100 + i)).ok, true, `candidate ${i + 1}`);
  assert.equal((await rl.checkChangeRate('198.51.100.77', 9200)).ok, true, 'the twentieth');
  assert.equal((await rl.checkChangeRate('198.51.100.77', 9201)).ok, false, 'the twenty-first from the same address');
  assert.equal((await rl.checkChangeRate('198.51.100.78', 9202)).ok, true, 'another address');
});

test('address changes use their own counters: they do not use up the starts of the same address', { skip }, async () => {
  for (let i = 0; i < 3; i++) await rl.checkChangeRate('192.0.2.50', 9300 + i);
  for (let i = 0; i < rl.CREATE_MAX_PER_IP; i++) assert.equal((await rl.checkCreateIp('192.0.2.50')).ok, true, `start ${i + 1}`);
});

test('article translations: twenty a day per coach, an outage gives the press back', { skip }, async () => {
  for (let i = 0; i < rl.TRANSLATE_MAX_PER_COACH; i++) assert.equal((await rl.checkTranslateRate(91)).ok, true);
  assert.equal(rl.TRANSLATE_MAX_PER_COACH, 20);
  assert.equal((await rl.checkTranslateRate(91)).ok, false, 'the twenty-first');
  assert.equal((await rl.checkTranslateRate(92)).ok, true, 'another coach');
  await rl.refundTranslateRate(91);
  assert.equal((await rl.checkTranslateRate(91)).ok, true, 'given back once');
});

test('a right code gives back exactly its own claim on the mailbox ceiling, never a concurrent wrong try', { skip }, async () => {
  const key = rl.rateKey('race@example.org');
  const ids = async () => (await raw`select id::text as id from rate_limit_hits where bucket like 'code-fail:coach:%' and key=${key} order by id`).map((r) => r.id);
  const mine = await rl.claimCodeFailure('coach', 'race@example.org'); // the try that will turn out right
  const afterMine = await ids();
  assert.equal(afterMine.length, 2, 'one hit in the hour counter, one in the day counter');
  await rl.claimCodeFailure('coach', 'race@example.org'); // a concurrent wrong try, recorded after it (its rows are the newest)
  const theirs = (await ids()).filter((id) => !afterMine.includes(id));
  await rl.refundCodeFailure(mine);
  assert.deepEqual(await ids(), theirs, 'the wrong try still counts; only the right one was given back');
});

test('a refusal for the day gives back the hour hit it just recorded, and only that one', { skip }, async () => {
  const key = rl.rateKey('day@example.org');
  for (let i = 0; i < rl.CODE_FAIL_MAX_PER_DAY; i++) await raw`insert into rate_limit_hits (bucket, key, at) values ('code-fail:candidate:24h', ${key}, (now() at time zone 'utc') - interval '2 hours')`;
  const r = await rl.claimCodeFailure('candidate', 'day@example.org');
  assert.equal(r.ok, false); assert.ok(r.retryAfterSec > 3600);
  assert.equal(await rows('code-fail:candidate:1h', key), 0, 'the refused try is not counted in the hour');
});
