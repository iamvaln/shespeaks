// Stage photos of a talk against a real Postgres and a throwaway uploads folder: portrait, gallery, order, and who may see them. Run: npm run test:db
import { test, before, after } from 'node:test';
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
let tp;
let raw;
let ev;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
/** A real (small) photo, each one different. */
let shade = 0;
const JPG = () => sharp({ create: { width: 40, height: 30, channels: 3, background: { r: (shade += 7) % 255, g: 80, b: 120 } } }).jpeg().toBuffer();

before(async () => {
  if (!admin) return;
  dbName = `ss_tphoto_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-tphoto-'));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = dataDir;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  tp = await import('../../src/lib/talk-photos.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
  [{ id: ev }] = await raw`insert into devfest_events (city, name, title, event_date) values ('yaounde', 'Yaoundé', 'DevFest Yaoundé 2026', '2026-11-21') returning id`;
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

/** A published talk of a speaker at « Jour J ». */
async function talk() {
  const [{ id: c }] = await raw`insert into candidates (token, name, city, status) values (${crypto.randomBytes(8).toString('hex')}, 'S', 'yaounde', 'jour_j') returning id`;
  const [{ id }] = await raw`insert into talks (candidate_id, event_id, published, public_name) values (${c}, ${ev}, 1, 'S') returning id`;
  return { id, candidate: c };
}
const onDisk = (filename) => fs.existsSync(path.join(dataDir, 'uploads', filename));

test('portrait apart from the gallery, gallery in upload order, files under talks/<id>/', { skip }, async () => {
  const t = await talk();
  const a = await tp.addTalkPhoto(t.id, await JPG(), { portrait: false });
  const b = await tp.addTalkPhoto(t.id, await JPG(), { portrait: false });
  const p = await tp.addTalkPhoto(t.id, await JPG(), { portrait: true });
  const all = await tp.talkPhotos(t.id);
  assert.equal(all.portrait.id, p.id);
  assert.deepEqual(all.gallery.map((x) => x.id), [a.id, b.id]);
  assert.ok(all.gallery.every((x) => x.filename.startsWith(`talks/${t.id}/`) && onDisk(x.filename)));
});

test('a new portrait replaces the old one, row and file', { skip }, async () => {
  const t = await talk();
  const first = await tp.addTalkPhoto(t.id, await JPG(), { portrait: true });
  const before = (await tp.talkPhotos(t.id)).portrait;
  const second = await tp.addTalkPhoto(t.id, await JPG(), { portrait: true });
  const now = await tp.talkPhotos(t.id);
  assert.equal(now.portrait.id, second.id);
  assert.notEqual(first.id, second.id);
  assert.equal((await raw`select count(*)::int as n from talk_photos where talk_id = ${t.id} and is_portrait = 1`)[0].n, 1);
  assert.equal(onDisk(before.filename), false);
});

test('12 gallery photos at most (the portrait does not count); not an image and empty files are refused', { skip }, async () => {
  const t = await talk();
  for (let i = 0; i < tp.MAX_TALK_PHOTOS; i++) assert.ok((await tp.addTalkPhoto(t.id, await JPG(), { portrait: false })).id);
  assert.equal((await tp.addTalkPhoto(t.id, await JPG(), { portrait: false })).error, 'too_many');
  assert.ok((await tp.addTalkPhoto(t.id, await JPG(), { portrait: true })).id);
  assert.equal((await tp.addTalkPhoto(t.id, Buffer.from('GIF89a not allowed'), { portrait: false })).error, 'bad_type');
  assert.equal((await tp.addTalkPhoto(t.id, Buffer.alloc(0), { portrait: false })).error, 'empty');
});

test('moving a photo swaps it with its neighbour; deleting removes row and file', { skip }, async () => {
  const t = await talk();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await tp.addTalkPhoto(t.id, await JPG(), { portrait: false })).id);
  await tp.moveTalkPhoto(t.id, ids[2], -1);
  assert.deepEqual((await tp.talkPhotos(t.id)).gallery.map((x) => x.id), [ids[0], ids[2], ids[1]]);
  await tp.moveTalkPhoto(t.id, ids[0], -1); // already first: nothing moves
  assert.deepEqual((await tp.talkPhotos(t.id)).gallery.map((x) => x.id), [ids[0], ids[2], ids[1]]);
  const gone = (await tp.talkPhotos(t.id)).gallery[0];
  await tp.deleteTalkPhoto(t.id, gone.id);
  assert.deepEqual((await tp.talkPhotos(t.id)).gallery.map((x) => x.id), [ids[2], ids[1]]);
  assert.equal(onDisk(gone.filename), false);
  const other = await talk();
  await tp.deleteTalkPhoto(other.id, ids[2]); // not this talk's photo: untouched
  assert.equal((await tp.talkPhotos(t.id)).gallery.length, 2);
});

test('a photo is public only while its talk is: published, at « Jour J »; a candidacy photo id is never one', { skip }, async () => {
  const t = await talk();
  const { id } = await tp.addTalkPhoto(t.id, await JPG(), { portrait: false });
  assert.equal((await tp.publicPhoto(id)).id, id);
  await raw`update talks set published = 0 where id = ${t.id}`;
  assert.equal(await tp.publicPhoto(id), null);
  await raw`update talks set published = 1 where id = ${t.id}`;
  await raw`update candidates set status = 'non_retenue' where id = ${t.candidate}`;
  assert.equal(await tp.publicPhoto(id), null);
  await raw`update candidates set status = 'jour_j' where id = ${t.candidate}`;
  await raw`select setval(pg_get_serial_sequence('photos', 'id'), 500000)`; // an id no stage photo has
  const [{ id: candidacyPhoto }] = await raw`insert into photos (candidate_id, filename, mime, size) values (${t.candidate}, 'x.jpg', 'image/jpeg', 1) returning id`;
  assert.equal(await tp.publicPhoto(candidacyPhoto), null);
  assert.equal(await tp.publicPhoto(999999), null);
});

test('a signed-in coach sees every stage photo (to check them before publishing); the public only those of public talks', { skip }, async () => {
  const t = await talk();
  await raw`update talks set published = 0 where id = ${t.id}`;
  const { id } = await tp.addTalkPhoto(t.id, await JPG(), { portrait: false });
  assert.equal(await tp.viewablePhoto(id, false), null);
  const forCoach = await tp.viewablePhoto(id, true);
  assert.deepEqual({ id: forCoach.photo.id, isPublic: forCoach.isPublic }, { id, isPublic: false });
  await raw`update talks set published = 1 where id = ${t.id}`;
  assert.equal((await tp.viewablePhoto(id, false)).isPublic, true);
  assert.equal(await tp.viewablePhoto(424242, true), null);
});

test('a stored photo has no metadata (EXIF, GPS) and is at most 1600 px, upright; a fake JPEG is refused', { skip }, async () => {
  const t = await talk();
  const phone = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#c33' } })
    .jpeg().withExif({ IFD0: { Copyright: 'home-gps-48.85-2.35', Artist: 'Her phone' } }).toBuffer();
  assert.ok((await sharp(phone).metadata()).exif, 'the fixture carries EXIF');
  const { id } = await tp.addTalkPhoto(t.id, phone, { portrait: false });
  const row = (await tp.talkPhotos(t.id)).gallery.find((p) => p.id === id);
  const stored = fs.readFileSync(path.join(dataDir, 'uploads', row.filename));
  const meta = await sharp(stored).metadata();
  assert.equal(meta.exif, undefined);
  assert.equal(stored.includes(Buffer.from('home-gps')), false);
  assert.equal(meta.width, 1600);
  assert.equal(meta.height, 1067);
  assert.deepEqual({ w: row.width, h: row.height, mime: row.mime, size: row.size }, { w: 1600, h: 1067, mime: 'image/jpeg', size: stored.length });
  const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(64)]);
  assert.equal((await tp.addTalkPhoto(t.id, fake, { portrait: false })).error, 'bad_type');
});

test('an image bigger than 60 million pixels is refused before it is decoded (a light file can hide a huge image)', { skip }, async () => {
  const t = await talk();
  const bomb = await sharp({ create: { width: 8000, height: 7600, channels: 3, background: '#fff' } }).jpeg({ quality: 10 }).toBuffer();
  assert.ok(bomb.length < 10 * 1024 * 1024, 'light enough to pass the 10 Mo check');
  assert.equal((await tp.addTalkPhoto(t.id, bomb, { portrait: false })).error, 'bad_type');
});

test('a photo that cannot be recorded leaves no file behind', { skip }, async () => {
  const before = fs.existsSync(path.join(dataDir, 'uploads', 'talks', '987654'));
  await assert.rejects(tp.addTalkPhoto(987654, await JPG(), { portrait: false }));
  assert.equal(before, false);
  const dir = path.join(dataDir, 'uploads', 'talks', '987654');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
});

test('the files of a candidate: her candidacy photos and the photos of her talks', { skip }, async () => {
  const t = await talk();
  const a = await tp.addTalkPhoto(t.id, await JPG(), { portrait: true });
  const b = await tp.addTalkPhoto(t.id, await JPG(), { portrait: false });
  await raw`insert into photos (candidate_id, filename, mime, size) values (${t.candidate}, 'candidates/x.jpg', 'image/jpeg', 10)`;
  const files = await tp.filesOfCandidate(t.candidate);
  const names = (await raw`select filename from talk_photos where id in (${a.id}, ${b.id})`).map((r) => r.filename);
  assert.deepEqual([...files].sort(), ['candidates/x.jpg', ...names].sort());
});
