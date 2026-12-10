// Images of an article against a real Postgres and a throwaway uploads folder: numbering, cover, captions, who may see them. Run: npm run test:db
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
let ap;
let ar;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };
let shade = 0;
const JPG = () => sharp({ create: { width: 40, height: 30, channels: 3, background: { r: (shade += 7) % 255, g: 80, b: 120 } } }).jpeg().toBuffer();
const onDisk = (filename) => fs.existsSync(path.join(dataDir, 'uploads', filename));

before(async () => {
  if (!admin) return;
  dbName = `ss_aphoto_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-aphoto-'));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = dataDir;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  ap = await import('../../src/lib/article-photos.ts');
  ar = await import('../../src/lib/articles.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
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

const article = () => ar.createArticle('fr');

test('images are numbered in their article, numbers never reused', { skip }, async () => {
  const a = await article();
  const one = await ap.addArticlePhoto(a, await JPG());
  const two = await ap.addArticlePhoto(a, await JPG());
  const three = await ap.addArticlePhoto(a, await JPG());
  assert.deepEqual([one.num, two.num, three.num], [1, 2, 3]);
  await ap.deleteArticlePhoto(a, two.id);
  assert.equal((await ap.addArticlePhoto(a, await JPG())).num, 4);
  assert.deepEqual((await ap.articlePhotos(a)).map((p) => p.num), [1, 3, 4]);
  assert.equal((await ap.addArticlePhoto(await article(), await JPG())).num, 1, 'each article counts from 1');
});

test('the last image deleted: its number is not given to the next one (the body may still place it)', { skip }, async () => {
  const a = await article();
  await ap.addArticlePhoto(a, await JPG());
  await ap.addArticlePhoto(a, await JPG());
  const three = await ap.addArticlePhoto(a, await JPG());
  await ap.deleteArticlePhoto(a, three.id);
  assert.equal((await ap.addArticlePhoto(a, await JPG())).num, 4, '[image 3] in the text must not silently show the new photo');
});

test('one cover at a time; captions trimmed, blank is none', { skip }, async () => {
  const a = await article();
  const x = await ap.addArticlePhoto(a, await JPG());
  const y = await ap.addArticlePhoto(a, await JPG());
  await ap.setCover(a, x.id);
  await ap.setCover(a, y.id);
  assert.deepEqual((await ap.articlePhotos(a)).map((p) => p.is_cover), [0, 1]);
  await ap.setCover(a, null);
  assert.deepEqual((await ap.articlePhotos(a)).map((p) => p.is_cover), [0, 0]);
  await ap.setCaptions(a, x.id, '  Répétition du 19 novembre ', ' ');
  const p = (await ap.articlePhotos(a))[0];
  assert.deepEqual([p.caption_fr, p.caption_en], ['Répétition du 19 novembre', null]);
  await ap.setCover(a, 999999);
  assert.deepEqual((await ap.articlePhotos(a)).map((q) => q.is_cover), [0, 0], 'a photo of another article is never its cover');
});

test('who may see an image: a coach always, the public once the article is published', { skip }, async () => {
  const a = await article();
  const { id } = await ap.addArticlePhoto(a, await JPG());
  assert.equal(await ap.viewableArticlePhoto(id, false), null);
  assert.equal((await ap.viewableArticlePhoto(id, true)).isPublic, false);
  await raw`update articles set published = 1 where id = ${a}`;
  assert.equal((await ap.viewableArticlePhoto(id, false)).isPublic, true);
  assert.equal(await ap.viewableArticlePhoto(0, true), null);
});

test('at most 30 images; a stored image has no metadata; a fake one is refused', { skip }, async () => {
  const a = await article();
  const phone = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#c33' } })
    .jpeg().withExif({ IFD0: { Copyright: 'home-gps-48.85-2.35' } }).toBuffer();
  const { id } = await ap.addArticlePhoto(a, phone);
  const row = (await ap.articlePhotos(a)).find((p) => p.id === id);
  const stored = fs.readFileSync(path.join(dataDir, 'uploads', row.filename));
  assert.equal((await sharp(stored).metadata()).exif, undefined);
  assert.equal(stored.includes(Buffer.from('home-gps')), false);
  assert.deepEqual([row.width, row.height], [1600, 1067]);
  const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(64)]);
  assert.equal((await ap.addArticlePhoto(a, fake)).error, 'bad_type');
  for (let i = 1; i < ap.MAX_ARTICLE_PHOTOS; i++) await raw`insert into article_photos (article_id, num, filename, mime, size) values (${a}, ${100 + i}, 'x', 'image/jpeg', 1)`;
  assert.equal((await ap.addArticlePhoto(a, await JPG())).error, 'too_many');
});

test('an image that cannot be recorded leaves no file; deleting an image or its article removes the files', { skip }, async () => {
  await assert.rejects(ap.addArticlePhoto(987654, await JPG()));
  const dir = path.join(dataDir, 'uploads', 'articles', '987654');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
  const a = await article();
  const x = await ap.addArticlePhoto(a, await JPG());
  const y = await ap.addArticlePhoto(a, await JPG());
  const [fx, fy] = (await ap.articlePhotos(a)).map((p) => p.filename);
  await ap.deleteArticlePhoto(a, x.id);
  assert.equal(onDisk(fx), false);
  assert.deepEqual(await ap.articlePhotoFiles(a), [fy]);
  await ar.deleteArticle(a);
  assert.equal(onDisk(fy), false);
  void y;
});
