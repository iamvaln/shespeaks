// Articles against a real Postgres: drafts never public, publishing rules, the language shown, the translation's freshness. Run: npm run test:db
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = '';
let dataDir = '';
let ar;
let rules;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_articles_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-articles-'));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = dataDir;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  ar = await import('../../src/lib/articles.ts');
  rules = await import('../../src/lib/article-rules.ts');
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

const FR = { title_fr: 'Bilan de la première édition', lead_fr: 'Deux DevFests, six femmes sur scène.', body_fr: 'Le texte.', title_en: '', lead_en: '', body_en: '' };
const clean = () => raw`delete from articles`;

test('a new article is a draft: nowhere public, visible to a coach on its page', { skip }, async () => {
  await clean();
  const id = await ar.createArticle('fr');
  assert.deepEqual(await ar.publicArticles('fr'), []);
  assert.equal(await ar.latestArticle('fr'), null);
  assert.equal(await ar.articleForPage(id, 'fr', false), null);
  assert.equal((await ar.articleForPage(id, 'fr', true)).draft, true);
});

test('publishing: refused while the source is not written; published_at set once and kept', { skip }, async () => {
  await clean();
  const id = await ar.createArticle('fr');
  const no = await ar.setPublished(id, true);
  assert.equal(no.ok, false);
  assert.match(no.msg, /en français/);
  assert.deepEqual(await ar.saveArticle(id, FR), { ok: true });
  assert.deepEqual(await ar.setPublished(id, true), { ok: true });
  const [first] = await raw`select published_at from articles where id = ${id}`;
  assert.ok(first.published_at);
  await ar.setPublished(id, false);
  assert.equal(await ar.articleForPage(id, 'fr', false), null, 'unpublished: gone');
  await ar.setPublished(id, true);
  assert.deepEqual((await raw`select published_at from articles where id = ${id}`)[0].published_at, first.published_at);
  const page = await ar.articleForPage(id, 'fr', false);
  assert.deepEqual({ title: page.title, draft: page.draft, slug: page.slug, lang: page.lang }, { title: 'Bilan de la première édition', draft: false, slug: `${id}-bilan-de-la-premiere-edition`, lang: 'fr' });
  assert.match(page.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('a published article cannot lose its source text', { skip }, async () => {
  await clean();
  const id = await ar.createArticle('fr');
  await ar.saveArticle(id, FR);
  await ar.setPublished(id, true);
  const r = await ar.saveArticle(id, { ...FR, title_fr: '  ' });
  assert.equal(r.ok, false);
  assert.equal((await raw`select title_fr from articles where id = ${id}`)[0].title_fr, 'Bilan de la première édition');
});

test('the language shown: English only when written, never a mix; hasOther when both are', { skip }, async () => {
  await clean();
  const id = await ar.createArticle('fr');
  await ar.saveArticle(id, FR);
  await ar.setPublished(id, true);
  let p = await ar.articleForPage(id, 'en', false);
  assert.deepEqual({ lang: p.lang, sourceLang: p.sourceLang, hasOther: p.hasOther }, { lang: 'fr', sourceLang: 'fr', hasOther: false });
  await ar.saveArticle(id, { ...FR, title_en: 'Review of the first edition', lead_en: 'Two DevFests.', body_en: 'The text.' });
  p = await ar.articleForPage(id, 'en', false);
  assert.deepEqual({ lang: p.lang, title: p.title, hasOther: p.hasOther, slug: p.slug }, { lang: 'en', title: 'Review of the first edition', hasOther: true, slug: `${id}-bilan-de-la-premiere-edition` });
});

test('the translation is marked as saved against the source, then stale once the source changes', { skip }, async () => {
  await clean();
  const id = await ar.createArticle('fr');
  await ar.saveArticle(id, FR);
  await ar.saveArticle(id, { ...FR, title_en: 'Review', lead_en: 'Two.', body_en: 'Text.' });
  assert.equal(rules.translationStale(await ar.getArticle(id)), false);
  await ar.saveArticle(id, { ...FR, body_fr: 'Un autre texte.', title_en: 'Review', lead_en: 'Two.', body_en: 'Text.' });
  assert.equal(rules.translationStale(await ar.getArticle(id)), true);
  await ar.saveArticle(id, { ...FR, body_fr: 'Un autre texte.', title_en: 'Review', lead_en: 'Two.', body_en: 'Another text.' });
  assert.equal(rules.translationStale(await ar.getArticle(id)), false, 'saved again: fresh');
});

test('lists: published only, most recently published first; the latest one for the home card', { skip }, async () => {
  await clean();
  const a = await ar.createArticle('fr');
  const b = await ar.createArticle('en');
  const draft = await ar.createArticle('fr');
  await ar.saveArticle(a, FR);
  await ar.saveArticle(b, { title_fr: '', lead_fr: '', body_fr: '', title_en: 'English one', lead_en: 'Lead.', body_en: 'Body.' });
  await ar.saveArticle(draft, FR);
  await ar.setPublished(a, true);
  await raw`update articles set published_at = published_at - interval '1 day' where id = ${a}`;
  await ar.setPublished(b, true);
  assert.deepEqual((await ar.publicArticles('fr')).map((x) => x.id), [b, a]);
  assert.equal((await ar.latestArticle('fr')).id, b);
  assert.equal((await ar.publicArticles('fr'))[0].lang, 'en', 'English only: shown in English');
  assert.equal((await ar.listArticles()).length, 3, 'the admin sees drafts');
});

test('deleting an article removes its rows and its files', { skip }, async () => {
  await clean();
  const id = await ar.createArticle('fr');
  const file = `articles/${id}/a.jpg`;
  fs.mkdirSync(path.join(dataDir, 'uploads', 'articles', String(id)), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'uploads', file), 'x');
  await raw`insert into article_photos (article_id, num, filename, mime, size) values (${id}, 1, ${file}, 'image/jpeg', 1)`;
  await ar.deleteArticle(id);
  assert.equal(await ar.getArticle(id), null);
  assert.equal(fs.existsSync(path.join(dataDir, 'uploads', file)), false);
});
