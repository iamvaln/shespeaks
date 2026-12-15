// What the dossier keeps of Vigie's accepted verdict, and who cleared a review. Run: npm run test:db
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
let dbName = ''; let db; let store; let raw; let coachId;
const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
const row = async (id) => (await raw`select * from candidates where id=${id}`)[0];
const newCandidate = async () => (await raw`insert into candidates (name, email) values ('Awa', ${`v${crypto.randomBytes(4).toString('hex')}@example.org`}) returning id`)[0].id;

before(async () => {
  if (!admin) return;
  dbName = `ss_vg_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url; process.env.SESSION_SECRET = 'test-secret';
  db = await import('../../src/lib/db.ts');
  store = await import('../../src/lib/vigie-store.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
  coachId = (await raw`insert into coaches (name, email) values ('Coach', 'coach-vg@example.org') returning id`)[0].id;
});
after(async () => {
  if (!admin) return;
  await raw?.end(); await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
});

test('save then clear', { skip }, async () => {
  const id = await newCandidate();
  assert.equal(store.needsReview(await row(id)), false);
  await store.saveVigieResult(id, { checkId: 'chk_1', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] });
  let c = await row(id);
  assert.equal(c.vigie_check_id, 'chk_1');
  assert.equal(c.vigie_verdict, 'review');
  assert.deepEqual(c.vigie_reasons, [{ code: 'ip_vpn', field: 'ip' }]);
  assert.ok(c.vigie_checked_at);
  assert.equal(store.needsReview(c), true);
  await store.clearVigieReview(id, coachId);
  c = await row(id);
  assert.equal(store.needsReview(c), false);
  assert.equal(c.vigie_cleared_by, coachId);
  assert.ok(c.vigie_cleared_at);
  await store.saveVigieResult(id, { checkId: 'chk_2', verdict: 'review', reasons: [] });
  c = await row(id);
  assert.equal(c.vigie_cleared_at, null);
  assert.equal(c.vigie_cleared_by, null);
  assert.equal(c.vigie_check_id, 'chk_2');
  assert.equal(store.needsReview(c), true);
});

test('keepClearance leaves a coach’s clearance as it is; the default resets it', { skip }, async () => {
  const id = await newCandidate();
  await store.saveVigieResult(id, { checkId: 'chk_k1', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] });
  await store.clearVigieReview(id, coachId);
  await store.saveVigieResult(id, { checkId: 'chk_k2', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] }, { keepClearance: true });
  let c = await row(id);
  assert.equal(c.vigie_check_id, 'chk_k2'); assert.ok(c.vigie_cleared_at); assert.equal(c.vigie_cleared_by, coachId);
  assert.equal(store.needsReview(c), false);
  await store.saveVigieResult(id, { checkId: 'chk_k3', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] }, { keepClearance: false });
  c = await row(id);
  assert.equal(c.vigie_cleared_at, null); assert.equal(c.vigie_cleared_by, null); assert.equal(store.needsReview(c), true);
});

test('clear does nothing on allow', { skip }, async () => {
  const id = await newCandidate();
  await store.saveVigieResult(id, { checkId: 'chk_3', verdict: 'allow', reasons: [] });
  await store.clearVigieReview(id, coachId);
  const c = await row(id);
  assert.equal(c.vigie_cleared_at, null);
  assert.equal(c.vigie_cleared_by, null);
  assert.equal(store.needsReview(c), false);
});

test('block is never stored', { skip }, async () => {
  const id = await newCandidate();
  await assert.rejects(raw`update candidates set vigie_verdict='block' where id=${id}`);
});
