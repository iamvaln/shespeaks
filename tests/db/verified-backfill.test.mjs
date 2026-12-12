// The backfill of migration 0022 (email_verified_at from what a candidate has already done), against a real Postgres. Run: npm run test:db
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import postgres from 'postgres';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = '';

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

after(async () => {
  if (!admin) return;
  if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

test('0022 backfill: earliest of an answered proposal and a candidate message, null when neither', { skip }, async () => {
  dbName = `ss_backfill_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);

  const file = fs.readFileSync('supabase/migrations/0022_login_codes_sessions.sql', 'utf8');
  const m = file.match(/^-- backfill:begin\n([\s\S]*?)^-- backfill:end$/m);
  assert.ok(m, 'the migration brackets its backfill between -- backfill:begin and -- backfill:end');

  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [{ id: both }] = await s`insert into candidates (token) values ('b1') returning id`;
    const [{ id: msgOnly }] = await s`insert into candidates (token) values ('b2') returning id`;
    const [{ id: none }] = await s`insert into candidates (token) values ('b3') returning id`;
    await s`insert into proposals (candidate_id, kind, payload, answered_at) values (${both}, 'choix', '{}','2026-10-13 05:23:04')`;
    await s`insert into messages (candidate_id, author, body, created_at) values (${both}, 'candidate', 'x', '2026-10-29 06:04:34'), (${msgOnly}, 'candidate', 'y', '2026-11-09 11:43:00'), (${none}, 'coach', 'z', '2026-11-01 08:00:00')`;
    await s`update candidates set email_verified_at = null`;

    await s.unsafe(m[1]);

    const rows = Object.fromEntries((await s`select id, to_char(email_verified_at, 'YYYY-MM-DD HH24:MI:SS') as v from candidates`).map((x) => [x.id, x.v]));
    assert.equal(rows[both], '2026-10-13 05:23:04');
    assert.equal(rows[msgOnly], '2026-11-09 11:43:00');
    assert.equal(rows[none], null);

    // idempotent: a verified email is never touched again
    await s`update candidates set email_verified_at = '2027-01-01 00:00:00' where id = ${both}`;
    await s.unsafe(m[1]);
    const [{ v }] = await s`select to_char(email_verified_at, 'YYYY-MM-DD HH24:MI:SS') as v from candidates where id = ${both}`;
    assert.equal(v, '2027-01-01 00:00:00');
  } finally { await s.end(); }
});
