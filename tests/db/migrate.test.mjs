// Integration tests for scripts/db.mjs against a real Postgres (set DATABASE_URL to a role allowed to CREATE DATABASE).
// Each test group uses its own throwaway database. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const NODE = ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs'];
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
const created = [];

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
async function freshDb() {
  const name = `ss_t_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${name}`);
  created.push(name);
  return { name, url: urlFor(name) };
}
const cli = (url, args, env = {}) => spawnSync('node', [...NODE, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url, ...env } });
const cliAsync = (url, args) => new Promise((res) => { const p = spawn('node', [...NODE, ...args], { env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } }); let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); p.on('close', (code) => res({ status: code, out })); });
const count = async (url, table) => { const s = postgres(url, { max: 1, onnotice: () => {} }); try { return (await s.unsafe(`select count(*)::int as n from ${table}`))[0].n; } finally { await s.end(); } };
const nFiles = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).length;

after(async () => { if (!admin) return; for (const n of created) await admin.unsafe(`drop database if exists ${n} with (force)`); await admin.end(); });

test('migrate applies every file once and records it; rerun is a no-op', { skip }, async () => {
  const { url } = await freshDb();
  const a = cli(url, ['migrate']);
  assert.equal(a.status, 0, a.stdout + a.stderr);
  assert.equal(await count(url, 'schema_migrations'), nFiles);
  assert.equal(await count(url, 'coaches'), 0, 'migrate must not seed');
  const b = cli(url, ['migrate']);
  assert.equal(b.status, 0);
  assert.match(b.stdout, /nothing to apply/);
  const s = cli(url, ['status']);
  assert.match(s.stdout, new RegExp(`${nFiles} applied, 0 pending`));
});

test('editing an applied migration is refused (exit 1) and nothing else runs', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const f of fs.readdirSync('supabase/migrations')) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0);
  fs.appendFileSync(path.join(dir, '0001_init.sql'), '\n-- sneaky edit\n');
  fs.writeFileSync(path.join(dir, '0003_new.sql'), 'create table should_not_exist (id int);');
  const r = cli(url, ['migrate'], { MIGRATIONS_DIR: dir });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /edited after being applied: 0001_init\.sql/);
  const s = postgres(url, { max: 1 });
  const [{ t }] = await s`select to_regclass('public.should_not_exist') as t`;
  await s.end();
  assert.equal(t, null, 'a pending migration must not run when an applied one was edited');
  assert.equal(cli(url, ['status'], { MIGRATIONS_DIR: dir }).status, 1);
});

test('a failing migration rolls back completely and is not recorded', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  fs.writeFileSync(path.join(dir, '0001_ok.sql'), 'create table a (id int);');
  fs.writeFileSync(path.join(dir, '0002_bad.sql'), 'create table b (id int); select * from does_not_exist;');
  const r = cli(url, ['migrate'], { MIGRATIONS_DIR: dir });
  assert.equal(r.status, 1);
  const s = postgres(url, { max: 1 });
  const [{ a, b }] = await s`select to_regclass('public.a') as a, to_regclass('public.b') as b`;
  const rows = await s`select filename from schema_migrations`;
  await s.end();
  assert.ok(a && !b, 'first file kept, failed file fully rolled back');
  assert.deepEqual(rows.map((x) => x.filename), ['0001_ok.sql']);
});

test('two builds migrating at the same time: no error, each file applied exactly once', { skip }, async () => {
  const { url } = await freshDb();
  const results = await Promise.all([cliAsync(url, ['setup']), cliAsync(url, ['setup']), cliAsync(url, ['setup'])]);
  for (const r of results) assert.equal(r.status, 0, r.out);
  assert.equal(await count(url, 'schema_migrations'), nFiles);
  assert.equal(await count(url, 'devfest_events'), 3);
});

test('seed is idempotent and never overwrites what a coach edited', { skip }, async () => {
  const { url } = await freshDb();
  const env = { ADMIN_EMAIL: 'Boss@Example.com', ADMIN_NAME: 'Boss' };
  assert.equal(cli(url, ['setup'], env).status, 0);
  const s = postgres(url, { max: 1 });
  await s`update devfest_events set event_date='2026-12-05', venue='Palais' where city='bamenda'`;
  await s`update coaches set name='Renamed'`;
  await s.end();
  assert.equal(cli(url, ['seed'], { ...env, ADMIN_EMAIL: 'other@example.com' }).status, 0);
  const t = postgres(url, { max: 1 });
  const [b] = await t`select event_date, venue from devfest_events where city='bamenda'`;
  const coaches = await t`select name, email from coaches`;
  await t.end();
  assert.deepEqual({ ...b }, { event_date: '2026-12-05', venue: 'Palais' });
  assert.deepEqual(coaches.map((c) => ({ ...c })), [{ name: 'Renamed', email: 'boss@example.com' }]);
});

test('deploy (the Vercel build step) honours MIGRATE_ON_BUILD and only runs on Vercel', { skip }, async () => {
  const { url } = await freshDb();
  const run = (env) => cli(url, ['deploy'], env);
  assert.match(run({}).stdout, /skipped, not on Vercel/);
  assert.match(run({ VERCEL: '1', VERCEL_ENV: 'preview', MIGRATE_ON_BUILD: 'false' }).stdout, /MIGRATE_ON_BUILD=false/);
  assert.match(run({ VERCEL: '1', VERCEL_ENV: 'preview', MIGRATE_ON_BUILD: 'production' }).stdout, /this is a preview build/);
  assert.equal(await count(url, 'schema_migrations').catch(() => 0), 0, 'nothing applied by the skipped runs');
  const ok = run({ VERCEL: '1', VERCEL_ENV: 'production', MIGRATE_ON_BUILD: 'production' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(await count(url, 'schema_migrations'), nFiles);
  const prev = run({ VERCEL: '1', VERCEL_ENV: 'preview' }); // default: all environments
  assert.match(prev.stdout, /nothing to apply/);
});

test('POSTGRES_URL with the Supabase integration "supa" parameter works', { skip }, async () => {
  const { url } = await freshDb();
  const r = spawnSync('node', [...NODE, 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, POSTGRES_URL: `${url}?supa=base-pooler.x` } });
  assert.equal(r.status, 0, r.stderr);
});

test('app runtime: a missing table gives an actionable message, not a bare Postgres error', { skip }, async () => {
  const { url } = await freshDb(); // empty database, no migrations
  process.env.POSTGRES_URL = url;
  delete process.env.DATABASE_URL;
  const db = await import(`../../src/lib/db.ts?x=${Date.now()}`);
  await assert.rejects(() => db.get('select * from devfest_events'), (e) => /npm run db:setup/.test(e.message) && /redeploy on Vercel/.test(e.message));
  await db.sql().end();
});

test('0003: existing events get a public title; the Douala link is only replaced if nobody edited it', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const f of ['0001_init.sql', '0002_email_provider_id.sql']) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0); // database as it was before 0003
  const s = postgres(url, { max: 1, onnotice: () => {} });
  await s`insert into devfest_events (city,name,event_date,submission_url) values ('kribi','Kribi','2027-03-01',null), ('douala','Douala','2026-11-28','https://devfest.gdgdouala.org/cfp'), ('yaounde','Yaoundé','2026-11-21','https://my-own-link.example')`;
  fs.copyFileSync('supabase/migrations/0003_events_title_poster.sql', path.join(dir, '0003_events_title_poster.sql'));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0);
  const rows = Object.fromEntries((await s`select city, title, submission_url from devfest_events`).map((r) => [r.city, r]));
  await s.end();
  assert.equal(rows.kribi.title, 'DevFest Kribi 2027');
  assert.equal(rows.douala.title, 'DevFest Douala 2026');
  assert.equal(rows.douala.submission_url, 'https://bit.ly/speakersdevfest26', 'untouched default is replaced by the official link');
  assert.equal(rows.yaounde.submission_url, 'https://my-own-link.example', 'an edited link is left alone');
});

test('seed gives every event its public title and never overwrites an edited one', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['setup']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const titles = (await s`select title from devfest_events order by city`).map((r) => r.title);
  assert.deepEqual(titles, ['DevFest Bamenda 2026', 'DevFest Douala 2026', 'DevFest Yaoundé 2026']);
  await s`update devfest_events set title='DevFest Douala (édition 2026)', poster_url='/events/douala.jpg' where city='douala'`;
  await s.end();
  assert.equal(cli(url, ['seed']).status, 0);
  const t = postgres(url, { max: 1, onnotice: () => {} });
  const [d] = await t`select title, poster_url from devfest_events where city='douala'`;
  await t.end();
  assert.deepEqual({ ...d }, { title: 'DevFest Douala (édition 2026)', poster_url: '/events/douala.jpg' });
});

test('0004: official posters are set only where none exists, and a removed poster is not restored by the seed', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const f of ['0001_init.sql', '0002_email_provider_id.sql', '0003_events_title_poster.sql']) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0); // database as it was before 0004
  const s = postgres(url, { max: 1, onnotice: () => {} });
  await s`insert into devfest_events (city,name,event_date,poster_url) values ('yaounde','Yaoundé','2026-11-21',null), ('douala','Douala','2026-11-28','/events/my-own.jpg'), ('kribi','Kribi','2027-03-01',null)`;
  fs.copyFileSync('supabase/migrations/0004_event_posters.sql', path.join(dir, '0004_event_posters.sql'));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0);
  const rows = Object.fromEntries((await s`select city, poster_url from devfest_events`).map((r) => [r.city, r.poster_url]));
  assert.equal(rows.yaounde, '/events/devfest-yaounde-2026.jpg');
  assert.equal(rows.douala, '/events/my-own.jpg', 'a poster chosen in the admin is kept');
  assert.equal(rows.kribi, null, 'other events are untouched');
  // a coach removes the Yaoundé poster: neither a re-run of the migrations nor the seed brings it back
  await s`update devfest_events set poster_url = null where city = 'yaounde'`;
  await s.end();
  assert.equal(cli(url, ['setup']).status, 0);
  const t = postgres(url, { max: 1, onnotice: () => {} });
  const [y] = await t`select poster_url from devfest_events where city='yaounde'`;
  await t.end();
  assert.equal(y.poster_url, null);
});

test('0006: candidates stuck on the removed photo screen go back to the last screen of their branch', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  const before = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql') && f < '0006');
  for (const f of before) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0); // database as it was before 0006
  const s = postgres(url, { max: 1, onnotice: () => {} });
  await s`insert into candidates (token, branch, current_screen, completed_at) values
    ('ta', 'A', 'photo', null), ('tb', 'B', 'photo', null), ('tc', 'C', 'photo', null), ('td', 'D', 'photo', null),
    ('tdone', 'A', 'done', now()), ('tmid', 'B', 'b1', null), ('tnobranch', null, 'photo', null)`;
  fs.copyFileSync('supabase/migrations/0006_form_without_photo_screen.sql', path.join(dir, '0006_form_without_photo_screen.sql'));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0);
  const rows = Object.fromEntries((await s`select token, current_screen from candidates`).map((r) => [r.token, r.current_screen]));
  await s.end();
  assert.deepEqual(rows, { ta: 'a2', tb: 'b2', tc: 'c2', td: 'd2', tdone: 'done', tmid: 'b1', tnobranch: 'photo' });
});

test('0007: the "heure non précisée" placeholder is cleared, a note typed by a coach is kept', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  const before = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql') && f < '0007');
  for (const f of before) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0); // database as it was before 0007
  const s = postgres(url, { max: 1, onnotice: () => {} });
  await s`insert into devfest_events (city,name,event_date,cfp_close_note) values ('douala','Douala','2026-11-28','heure non précisée'), ('yaounde','Yaoundé','2026-11-21','à 23 h 59 (heure de Yaoundé)'), ('kribi','Kribi','2027-03-01',null)`;
  fs.copyFileSync('supabase/migrations/0007_clear_unknown_time_note.sql', path.join(dir, '0007_clear_unknown_time_note.sql'));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0);
  const rows = Object.fromEntries((await s`select city, cfp_close_note from devfest_events`).map((r) => [r.city, r.cfp_close_note]));
  await s.end();
  assert.deepEqual(rows, { douala: null, yaounde: 'à 23 h 59 (heure de Yaoundé)', kribi: null });
});

test('a fresh database gets both posters from the seed, and the files exist', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['setup']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const rows = Object.fromEntries((await s`select city, poster_url from devfest_events`).map((r) => [r.city, r.poster_url]));
  await s.end();
  assert.deepEqual(rows, { yaounde: '/events/devfest-yaounde-2026.jpg', douala: '/events/devfest-douala-2026.jpg', bamenda: null });
  for (const u of [rows.yaounde, rows.douala]) assert.ok(fs.existsSync(path.join('public', u)), `${u} is missing from public/`);
});

test('0018 creates talks and talk_photos; one talk per candidate and event', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['migrate']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [{ id: ev }] = await s`insert into devfest_events (city, name) values ('yaounde', 'Yaoundé') returning id`;
    const [{ id: c }] = await s`insert into candidates default values returning id`;
    const [{ id: talk }] = await s`insert into talks (candidate_id, event_id) values (${c}, ${ev}) returning id`;
    await s`insert into talk_photos (talk_id, filename, mime, size, is_portrait) values (${talk}, 'talks/1/a.jpg', 'image/jpeg', 10, 1)`;
    await assert.rejects(s`insert into talks (candidate_id, event_id) values (${c}, ${ev})`, (e) => e.code === '23505');
    await assert.rejects(s`insert into talk_photos (talk_id, filename, mime, size, is_portrait) values (${talk}, 'talks/1/b.jpg', 'image/jpeg', 10, 1)`, (e) => e.code === '23505', 'one portrait per talk');
    await s`insert into talk_photos (talk_id, filename, mime, size) values (${talk}, 'talks/1/c.jpg', 'image/jpeg', 10), (${talk}, 'talks/1/d.jpg', 'image/jpeg', 10)`;
    await s`delete from candidates where id = ${c}`;
    assert.equal((await s`select count(*)::int as n from talk_photos`)[0].n, 0, 'photos go with the candidate');
  } finally { await s.end(); }
});

test('migration 0019: articles and their photos, one cover per article', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['migrate']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await assert.rejects(s`insert into articles (source_lang) values ('de')`, (e) => e.code === '23514', 'fr or en only');
    const [{ id: a }] = await s`insert into articles (source_lang, title_fr) values ('fr', 'Bilan') returning id`;
    await s`insert into article_photos (article_id, num, filename, mime, size, is_cover) values (${a}, 1, 'articles/1/a.jpg', 'image/jpeg', 10, 1)`;
    await assert.rejects(s`insert into article_photos (article_id, num, filename, mime, size, is_cover) values (${a}, 2, 'articles/1/b.jpg', 'image/jpeg', 10, 1)`, (e) => e.code === '23505', 'one cover per article');
    await assert.rejects(s`insert into article_photos (article_id, num, filename, mime, size) values (${a}, 1, 'articles/1/c.jpg', 'image/jpeg', 10)`, (e) => e.code === '23505', 'numbers unique per article');
    await s`delete from articles where id = ${a}`;
    assert.equal((await s`select count(*)::int as n from article_photos`)[0].n, 0, 'photos go with the article');
  } finally { await s.end(); }
});

test('migration 0020: events get ask_transmission, off unless a coach turns it on', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['migrate']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await s`insert into devfest_events (city, name) values ('iwd-yaounde-2027', 'Yaoundé')`;
    assert.deepEqual((await s`select ask_transmission from devfest_events`).map((r) => r.ask_transmission), [0]);
    await assert.rejects(s`update devfest_events set ask_transmission = null`, (e) => e.code === '23502', 'never null');
  } finally { await s.end(); }
});

test('migration 0022: sessions, login codes, domain rules and verified emails', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['migrate']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const tables = (await s`select table_name from information_schema.tables where table_schema='public' and table_name in ('sessions','login_codes','email_domain_rules')`).map((r) => r.table_name).sort();
    assert.deepEqual(tables, ['email_domain_rules', 'login_codes', 'sessions']);
    const cols = (await s`select table_name from information_schema.columns where table_schema='public' and column_name='email_verified_at'`).map((r) => r.table_name).sort();
    assert.deepEqual(cols, ['candidates', 'coaches']);
    const [{ id: c }] = await s`insert into candidates default values returning id`;
    const [{ id: k }] = await s`insert into coaches (email, name) values ('c0022@example.com', 'C') returning id`;
    const ins = (subject, cand, coach) => s`insert into sessions (token_hash, subject, candidate_id, coach_id, expires_at) values (${crypto.randomBytes(8).toString('hex')}, ${subject}, ${cand}, ${coach}, now() + interval '1 day')`;
    await ins('candidate', c, null);
    await ins('coach', null, k);
    await assert.rejects(ins('candidate', c, k), (e) => e.code === '23514', 'exactly one owner');
    await assert.rejects(ins('candidate', null, k), (e) => e.code === '23514', 'owner matches subject');
    await assert.rejects(ins('coach', c, null), (e) => e.code === '23514', 'owner matches subject');
    await assert.rejects(ins('coach', null, null), (e) => e.code === '23514', 'an owner is required');
    await s`delete from candidates where id = ${c}`;
    assert.equal((await s`select count(*)::int as n from sessions`)[0].n, 1, 'sessions go with their candidate');
    await assert.rejects(s`insert into login_codes (purpose, mailbox, code_hash, expires_at) values ('admin', 'a@b.c', 'h', now())`, (e) => e.code === '23514');
    await assert.rejects(s`insert into email_domain_rules (domain, kind) values ('x.test', 'maybe')`, (e) => e.code === '23514');
    await s`insert into email_domain_rules (domain, kind) values ('x.test', 'block')`;
    await assert.rejects(s`insert into email_domain_rules (domain, kind) values ('x.test', 'allow')`, (e) => e.code === '23505');
  } finally { await s.end(); }
});

test('0024: the plaintext key becomes optional first, so the code that no longer writes it runs before the drop', { skip }, async () => {
  const { url } = await freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const f of fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql') && f < '0025')) fs.copyFileSync(path.join('supabase/migrations', f), path.join(dir, f));
  assert.equal(cli(url, ['migrate'], { MIGRATIONS_DIR: dir }).status, 0); // up to 0024, not 0025: a release with the new code, before the drop
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const col = await s`select is_nullable from information_schema.columns where table_schema='public' and table_name='candidates' and column_name='token'`;
    assert.deepEqual(col.map((r) => r.is_nullable), ['YES'], 'candidates.token is still there, now optional');
    const [{ id }] = await s`insert into candidates (locale, coach_id) values ('fr', null) returning id`;
    assert.ok(id, 'a dossier is created without a token, as data.ts does');
    await s`insert into candidates (token, locale) values ('old-code-still-writes-it', 'fr')`; // the previous release still runs
    const tabs = await s`select table_name from information_schema.tables where table_schema='public' and table_name in ('login_tokens','resume_codes')`;
    assert.equal(tabs.length, 2, 'the old tables stay until 0025');
  } finally { await s.end(); }
});

test('0025: the plaintext keys and the old code tables are gone', { skip }, async () => {
  const { url } = await freshDb();
  assert.equal(cli(url, ['migrate']).status, 0);
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const col = await s`select 1 from information_schema.columns where table_schema='public' and table_name='candidates' and column_name='token'`;
    assert.equal(col.length, 0, 'candidates.token is dropped');
    const tabs = await s`select table_name from information_schema.tables where table_schema='public' and table_name in ('login_tokens','resume_codes')`;
    assert.equal(tabs.length, 0, 'login_tokens and resume_codes are dropped');
    assert.equal(cli(url, ['migrate']).status, 0, 'rerun is a no-op');
  } finally { await s.end(); }
});
