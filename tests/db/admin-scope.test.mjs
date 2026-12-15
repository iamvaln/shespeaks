// Admin lists and counts over a scope (all candidates, or one coach's), the unassigned count and « Talks à publier », against a real
// Postgres. Run: npm run test:db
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
let A;
let raw;
let C, D;
const ids = {}; // c1 (message), c2 (answer) of C; d1, d2 of D; free

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_scope_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  A = await import('../../src/lib/admin-data.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
  C = (await raw`insert into coaches (name, email) values ('Coach C', 'c@example.org') returning id`)[0].id;
  D = (await raw`insert into coaches (name, email) values ('Coach D', 'd@example.org') returning id`)[0].id;
  const cand = async (name, coach) => (await raw`insert into candidates (name, status, coach_id) values (${name}, 'diagnostic_recu', ${coach}) returning id`)[0].id;
  const message = (id) => raw`insert into messages (candidate_id, author, body) values (${id}, 'candidate', 'hello')`;
  const answer = (id) => raw`insert into proposals (candidate_id, kind, payload, state, response, answered_at) values (${id}, 'sujet', '{}', 'repondue', 'approuvee', now() at time zone 'utc')`;
  const notice = (id) => raw`insert into email_log (kind, to_addr, subject, body_text, status, candidate_id) values ('coach_message', 'x@example.org', 's', 'b', 'logged', ${id})`;
  ids.c1 = await cand('Cand C1', C); ids.c2 = await cand('Cand C2', C);
  ids.d1 = await cand('Cand D1', D); ids.d2 = await cand('Cand D2', D);
  ids.free = await cand('Cand Free', null);
  for (const id of [ids.c1, ids.d1]) { await message(id); await notice(id); }
  for (const id of [ids.c2, ids.d2]) await answer(id);
  await notice(ids.free);
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

const own = (id) => ({ kind: 'own', coachId: id });
const ALL = { kind: 'all' };
const sorted = (a) => [...a].sort((x, y) => x - y);

test('candidateRows: a coach sees only her candidates, all sees everyone', { skip }, async () => {
  assert.deepEqual(sorted((await A.candidateRows(own(C))).map((r) => r.id)), sorted([ids.c1, ids.c2]));
  assert.deepEqual(sorted((await A.candidateRows(ALL)).map((r) => r.id)), sorted(Object.values(ids)));
});

test('candidateRows reads only the proposals of the scope', { skip }, async () => {
  const rows = await A.candidateRows(own(C));
  assert.equal(rows.find((r) => r.id === ids.c2).proposal_count, 1);
  assert.ok(!rows.some((r) => r.id === ids.d2));
});

test('countToProcess counts her candidates only', { skip }, async () => {
  const mine = await A.countToProcess(own(C));
  const theirs = await A.countToProcess(own(D));
  const everyone = await A.countToProcess(ALL);
  assert.equal(mine, theirs);
  assert.ok(mine >= 1);
  assert.equal(everyone, mine + theirs + 1, 'all = C + D + the one without coach');
});

test('answersToHandle and recentNotices follow the scope', { skip }, async () => {
  assert.deepEqual((await A.answersToHandle(own(C))).map((x) => x.id), [ids.c2]);
  assert.deepEqual(sorted((await A.answersToHandle(ALL)).map((x) => x.id)), sorted([ids.c2, ids.d2]));
  assert.deepEqual((await A.recentNotices(own(C), 50)).map((n) => n.candidate_id), [ids.c1]);
  assert.deepEqual(sorted((await A.recentNotices(ALL, 50)).map((n) => n.candidate_id)), sorted([ids.c1, ids.d1, ids.free]));
});

test('countUnassigned counts named candidates without coach', { skip }, async () => {
  assert.equal(await A.countUnassigned(), 1);
});

test('talksToPublish lists saved unpublished talks, oldest first', { skip }, async () => {
  const ev = (await raw`insert into devfest_events (city, name, event_date) values ('douala', 'Douala', '2026-11-28') returning id`)[0].id;
  const ev2 = (await raw`insert into devfest_events (city, name, event_date) values ('yaounde', 'Yaoundé', '2026-11-21') returning id`)[0].id;
  await raw`insert into talks (candidate_id, event_id, published, updated_at) values (${ids.d1}, ${ev}, 0, '2026-12-02')`;
  await raw`insert into talks (candidate_id, event_id, published, updated_at) values (${ids.c1}, ${ev}, 0, '2026-12-01')`;
  await raw`insert into talks (candidate_id, event_id, published, updated_at) values (${ids.c2}, ${ev}, 1, '2026-11-30')`;
  await raw`insert into talks (candidate_id, event_id, published, updated_at) values (${ids.c1}, ${ev2}, 0, '2026-12-03')`;
  const list = await A.talksToPublish();
  assert.deepEqual(list.map((t) => t.candidate_id), [ids.c1, ids.d1, ids.c1]);
  assert.deepEqual(list.map((t) => t.event_id), [ev, ev, ev2]);
  assert.equal(list[0].name, 'Cand C1');
  assert.equal(list[0].coach_name, 'Coach C');
  assert.ok(list[0].updated_at);
});
