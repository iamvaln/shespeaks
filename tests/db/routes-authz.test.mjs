// The team API routes (photo reads and uploads) called directly, as Next calls them, against a real Postgres: each checks its permission and
// the coach's scope instead of « is signed in ». Run: npm run test:db
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import sharp from 'sharp';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = '';
let dataDir = '';
let raw;
let sessions;
let cookies;
let routes = {};
let C, D, A; // a coach, another coach, an admin
let mine, theirs, third;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
const JPG = () => sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 80, b: 120 } } }).jpeg().toBuffer();

before(async () => {
  if (!admin) return;
  dbName = `ss_routes_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-routes-'));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = dataDir;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.RESEND_API_KEY;
  sessions = await import('../../src/lib/sessions.ts');
  cookies = await import('../../src/lib/session-cookies.ts');
  const storage = await import('../../src/lib/storage.ts');
  routes.photo = await import('../../src/app/api/photos/[id]/route.ts');
  routes.talkPhoto = await import('../../src/app/api/talk-photos/[id]/route.ts');
  routes.articlePhoto = await import('../../src/app/api/article-photos/[id]/route.ts');
  routes.talkUpload = await import('../../src/app/api/admin/talks/[id]/photos/route.ts');
  routes.articleUpload = await import('../../src/app/api/admin/articles/[id]/photos/route.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
  C = await member('Coach C', ['coach']);
  D = await member('Coach D', ['coach']);
  A = await member('Admin A', ['admin']);
  const [{ id: ev }] = await raw`insert into devfest_events (city, name, title, event_date) values ('yaounde', 'Yaoundé', 'DevFest Yaoundé 2026', '2026-11-21') returning id`;
  const bytes = await JPG();
  const seed = async (coachId) => {
    const t = crypto.randomBytes(4).toString('hex');
    const [{ id }] = await raw`insert into candidates (name, email, locale, city, branch, status, coach_id) values (${'Cand ' + t}, ${t + '@example.org'}, 'fr', 'yaounde', 'A', 'diagnostic_recu', ${coachId}) returning id`;
    const [{ id: photo }] = await raw`insert into photos (candidate_id, filename, mime, size) values (${id}, ${id + '/p.jpg'}, 'image/jpeg', ${bytes.length}) returning id`;
    await storage.putObject(id + '/p.jpg', bytes, 'image/jpeg');
    const [{ id: talk }] = await raw`insert into talks (candidate_id, event_id, published, public_name) values (${id}, ${ev}, 0, 'Cand') returning id`;
    const [{ id: talkPhoto }] = await raw`insert into talk_photos (talk_id, filename, mime, size) values (${talk}, ${'talks/' + talk + '/a.jpg'}, 'image/jpeg', ${bytes.length}) returning id`;
    await storage.putObject('talks/' + talk + '/a.jpg', bytes, 'image/jpeg');
    return { id, photo, talk, talkPhoto };
  };
  mine = await seed(C);
  theirs = await seed(D);
  third = await seed(D);
  const [{ id: art }] = await raw`insert into articles (source_lang, published, title_fr) values ('fr', 0, 'Brouillon') returning id`;
  const [{ id: artPhoto }] = await raw`insert into article_photos (article_id, num, filename, mime, size) values (${art}, 1, ${'articles/' + art + '/1.jpg'}, 'image/jpeg', ${bytes.length}) returning id`;
  await storage.putObject('articles/' + art + '/1.jpg', bytes, 'image/jpeg');
  mine.article = art; mine.articlePhoto = artPhoto;
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => { globalThis.__ssCookies = {}; });

async function member(name, roles) {
  const email = `${name.toLowerCase().replace(/\s+/g, '-')}-${crypto.randomBytes(3).toString('hex')}@example.org`;
  const [{ id }] = await raw`insert into coaches (name, email) values (${name}, ${email}) returning id`;
  for (const role of roles) await raw`insert into team_roles (coach_id, role) values (${id}, ${role})`;
  return id;
}
const signIn = async (coachId) => { globalThis.__ssCookies[cookies.COACH_COOKIE] = await sessions.createSession({ subject: 'coach', coachId }); };
const ctx = (id) => ({ params: Promise.resolve({ id: String(id) }) });
const get = (mod, id) => mod.GET(new Request('http://x/'), ctx(id));
const upload = (mod, id) => {
  const f = new FormData();
  f.append('file', new File([Buffer.from('not an image')], 'a.jpg', { type: 'image/jpeg' }));
  return mod.POST(new Request('http://x/', { method: 'POST', body: f }), ctx(id));
};

test('candidacy photo: owner or a member who may view the candidate, otherwise 404', { skip }, async () => {
  assert.equal((await get(routes.photo, mine.photo)).status, 404, 'no session');
  await signIn(C);
  assert.equal((await get(routes.photo, mine.photo)).status, 200);
  assert.equal((await get(routes.photo, theirs.photo)).status, 404);
  assert.equal((await get(routes.photo, 'abc')).status, 404);
  globalThis.__ssCookies = {};
  await signIn(A);
  assert.equal((await get(routes.photo, theirs.photo)).status, 200);
  globalThis.__ssCookies = {};
  globalThis.__ssCookies[cookies.CANDIDATE_COOKIE] = await sessions.createSession({ subject: 'candidate', candidateId: theirs.id });
  assert.equal((await get(routes.photo, theirs.photo)).status, 200, 'owner');
  assert.equal((await get(routes.photo, mine.photo)).status, 404, 'another candidate');
});

test('candidacy photo: a candidate cookie does not hide the team session', { skip }, async () => {
  globalThis.__ssCookies[cookies.CANDIDATE_COOKIE] = await sessions.createSession({ subject: 'candidate', candidateId: theirs.id });
  await signIn(C);
  assert.equal((await get(routes.photo, mine.photo)).status, 200, 'her own candidate, through the team session');
  assert.equal((await get(routes.photo, theirs.photo)).status, 200, 'the candidate whose cookie she holds');
  assert.equal((await get(routes.photo, third.photo)).status, 404, 'a third candidate out of her scope');
});

test('talk photo of an unpublished talk: only a member who may view its candidate', { skip }, async () => {
  assert.equal((await get(routes.talkPhoto, mine.talkPhoto)).status, 404, 'no session');
  await signIn(C);
  assert.equal((await get(routes.talkPhoto, mine.talkPhoto)).status, 200);
  assert.equal((await get(routes.talkPhoto, theirs.talkPhoto)).status, 404);
  globalThis.__ssCookies = {};
  await signIn(A);
  assert.equal((await get(routes.talkPhoto, theirs.talkPhoto)).status, 200);
});

test('article photo of a draft: only articles.manage', { skip }, async () => {
  assert.equal((await get(routes.articlePhoto, mine.articlePhoto)).status, 404, 'no session');
  await signIn(C);
  assert.equal((await get(routes.articlePhoto, mine.articlePhoto)).status, 404, 'a coach does not manage articles');
  globalThis.__ssCookies = {};
  await signIn(A);
  assert.equal((await get(routes.articlePhoto, mine.articlePhoto)).status, 200);
});

test('talk photo upload: 403 without a session, 404 out of scope, accepted in scope', { skip }, async () => {
  const none = await upload(routes.talkUpload, mine.talk);
  assert.equal(none.status, 403);
  assert.deepEqual(await none.json(), { ok: false, msg: 'Connecte-toi à l’espace coach.' });
  await signIn(C);
  const out = await upload(routes.talkUpload, theirs.talk);
  assert.equal(out.status, 404);
  assert.deepEqual(await out.json(), { ok: false, msg: 'Talk introuvable : enregistre d’abord le bloc.' });
  assert.equal((await upload(routes.talkUpload, 999999)).status, 404);
  assert.notEqual((await upload(routes.talkUpload, mine.talk)).status, 404, 'in scope: reaches the upload itself');
  globalThis.__ssCookies = {};
  await signIn(A);
  assert.notEqual((await upload(routes.talkUpload, theirs.talk)).status, 404);
});

test('article photo upload: 403 without a session, 404 without articles.manage', { skip }, async () => {
  assert.equal((await upload(routes.articleUpload, mine.article)).status, 403);
  await signIn(C);
  assert.equal((await upload(routes.articleUpload, mine.article)).status, 404);
  globalThis.__ssCookies = {};
  await signIn(A);
  assert.notEqual((await upload(routes.articleUpload, mine.article)).status, 404);
});
