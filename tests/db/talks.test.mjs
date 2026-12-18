// Public talks against a real Postgres: figures, the « Sur le site » save, and who may be shown. Run: npm run test:db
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
let talks;
let proof;
let raw;
let yde;
let dla;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_talks_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  process.env.SESSION_SECRET = 'test-secret';
  delete process.env.RESEND_API_KEY;
  talks = await import('../../src/lib/talks.ts');
  proof = await import('../../src/lib/proof.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
  [{ id: yde }] = await raw`insert into devfest_events (city, name, title, event_date) values ('yaounde', 'Yaoundé', 'DevFest Yaoundé 2026', '2026-11-21') returning id`;
  [{ id: dla }] = await raw`insert into devfest_events (city, name, title, event_date) values ('douala', 'Douala', 'DevFest Douala 2026', '2026-11-28') returning id`;
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

/** A candidate with a finished form and a subject. */
async function candidate({ status = 'jour_j', city = 'yaounde', state = 'retenue', name = 'Test Speaker', title = 'Mon talk', abstract = 'Le résumé.', lang = 'fr' } = {}) {
  const [{ id }] = await raw`insert into candidates (name, city, status, completed_at, talk_language)
    values (${name}, ${city}, ${status}, now() at time zone 'utc', ${lang}) returning id`;
  await raw`insert into subjects (candidate_id, title, abstract, application_state) values (${id}, ${title}, ${abstract}, ${state})`;
  return id;
}
const fields = (over = {}) => ({ published: true, public_name: 'Sandra Macheu', title_fr: '', title_en: '', tagline_fr: 'Étudiante', tagline_en: 'Student', summary_fr: 'Résumé public', summary_en: '', testimonial_fr: 'Une belle expérience.', testimonial_en: '', quote_fr: 'Une phrase forte.', quote_en: '', on_home: false, ...over });
const clean = async () => { await raw`delete from talks`; await raw`delete from subjects`; await raw`delete from candidates`; };

test('figures: none while nobody is on stage, then the same numbers as the pure rule', { skip }, async () => {
  await clean();
  await candidate({ status: 'retenue' });
  assert.equal(await talks.loadFigures(), null);
  await candidate();
  await candidate({ status: 'non_retenue', state: 'soumise', city: 'douala' });
  const f = await talks.loadFigures();
  assert.deepEqual({ a: f.applicants, s: f.sent, r: f.selected, o: f.onStage }, { a: 3, s: 3, r: 2, o: 1 });
  assert.deepEqual(f.events.map((e) => e.name), ['DevFest Yaoundé 2026']);
});

test('the fiche says why « Sur le site » is closed', { skip }, async () => {
  await clean();
  const notYet = await candidate({ status: 'retenue' });
  assert.match((await talks.talkForFiche(notYet)).refusal, /Jour J/);
  const elsewhere = await candidate({ city: 'autre' });
  await raw`update candidates set city_other = 'TEDx Yaoundé' where id = ${elsewhere}`;
  assert.match((await talks.talkForFiche(elsewhere)).refusal, /calendrier/);
  const ok = await candidate();
  const r = await talks.talkForFiche(ok);
  assert.equal(r.refusal, null);
  assert.equal(r.event.id, yde);
  assert.equal(r.talk, null);
});

test('saving « Sur le site »: one talk per speaker and event, published_at set once', { skip }, async () => {
  await clean();
  const id = await candidate();
  const a = await talks.saveTalk(id, fields({ published: false }));
  assert.equal(a.ok, true);
  assert.equal((await raw`select published_at from talks where id = ${a.talkId}`)[0].published_at, null);
  const b = await talks.saveTalk(id, fields());
  assert.equal(b.talkId, a.talkId);
  const [first] = await raw`select published_at from talks where id = ${a.talkId}`;
  assert.ok(first.published_at);
  await talks.saveTalk(id, fields({ tagline_fr: 'Ingénieure' }));
  const rows = await raw`select published_at, tagline_fr from talks where candidate_id = ${id}`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tagline_fr, 'Ingénieure');
  assert.deepEqual(rows[0].published_at, first.published_at);
});

test('publishing without a public name is refused; a closed block cannot be saved', { skip }, async () => {
  await clean();
  const id = await candidate();
  const r = await talks.saveTalk(id, fields({ public_name: '  ' }));
  assert.equal(r.ok, false);
  assert.match(r.msg, /nom public/);
  const later = await candidate({ status: 'retenue' });
  assert.equal((await talks.saveTalk(later, fields())).ok, false);
  assert.equal((await raw`select count(*)::int as n from talks`)[0].n, 0);
});

test('defaults of a new talk: her name, and the abstract in the language of her talk', { skip }, async () => {
  assert.deepEqual(talks.newTalkDefaults({ name: 'Anita Dongmo', talk_language: 'fr' }, { abstract: 'Résumé' }), { public_name: 'Anita Dongmo', summary_fr: 'Résumé', summary_en: '' });
  assert.deepEqual(talks.newTalkDefaults({ name: 'Sophie', talk_language: 'en' }, { abstract: 'Abstract' }), { public_name: 'Sophie', summary_fr: '', summary_en: 'Abstract' });
  assert.deepEqual(talks.newTalkDefaults({ name: null, talk_language: null }, undefined), { public_name: '', summary_fr: '', summary_en: '' });
});

test('public talks: only published, at « Jour J », with their event; gone as soon as one condition fails', { skip }, async () => {
  await clean();
  const id = await candidate({ title: 'Cloud et cybersécurité' });
  const { talkId } = await talks.saveTalk(id, fields());
  let list = await talks.publicTalks('fr');
  assert.equal(list.length, 1);
  assert.deepEqual({ id: list[0].id, name: list[0].name, title: list[0].title, event: list[0].event.name, slug: list[0].slug },
    { id: talkId, name: 'Sandra Macheu', title: 'Cloud et cybersécurité', event: 'DevFest Yaoundé 2026', slug: proof.talkSlug(talkId, 'Sandra Macheu') });
  assert.equal((await talks.publicTalk(talkId, 'fr')).summary, 'Résumé public');

  await raw`update candidates set status = 'repetition_faite' where id = ${id}`;
  assert.deepEqual(await talks.publicTalks('fr'), []);
  assert.equal(await talks.publicTalk(talkId, 'fr'), null);
  await raw`update candidates set status = 'jour_j' where id = ${id}`;
  await raw`update talks set published = 0 where id = ${talkId}`;
  assert.deepEqual(await talks.publicTalks('fr'), []);
  await raw`update talks set published = 1 where id = ${talkId}`;
  assert.equal((await talks.publicTalks('fr')).length, 1);
  await raw`delete from devfest_events where id = ${yde}`;
  assert.deepEqual(await talks.publicTalks('fr'), [], 'an event removed from the calendar takes its talks off the site');
  [{ id: yde }] = await raw`insert into devfest_events (city, name, title, event_date) values ('yaounde', 'Yaoundé', 'DevFest Yaoundé 2026', '2026-11-21') returning id`;
});

test('public talks: most recent event first; texts in the asked language, else the other one', { skip }, async () => {
  await clean();
  const a = await candidate({ name: 'A' });
  const b = await candidate({ name: 'B', city: 'douala' });
  await talks.saveTalk(a, fields({ public_name: 'A' }));
  await talks.saveTalk(b, fields({ public_name: 'B', testimonial_fr: '', testimonial_en: 'Only in English.' }));
  const list = await talks.publicTalks('fr');
  assert.deepEqual(list.map((t) => t.name), ['B', 'A'], 'Douala (28 Nov.) before Yaoundé (21 Nov.)');
  assert.equal(list[0].testimonial, 'Only in English.');
  assert.equal((await talks.publicTalks('en'))[1].tagline, 'Student');
});

test('home testimonials: only the talks the coach put on the home page, the others stay in Talks', { skip }, async () => {
  await clean();
  for (const n of ['A', 'B']) await talks.saveTalk(await candidate({ name: n }), fields({ public_name: n, on_home: true }));
  await talks.saveTalk(await candidate({ name: 'Quoted' }), fields({ public_name: 'Quoted' }));
  const home = await talks.homeTestimonials('fr');
  assert.deepEqual(home.map((t) => t.name).sort(), ['A', 'B']);
  assert.ok(home.every((t) => t.quote === 'Une phrase forte.'));
  assert.equal((await talks.publicTalks('fr')).length, 3, 'the one off the home page is still listed in Talks');
});

test('home page: HOME_MAX talks at most; one more is refused, naming them, until one leaves', { skip }, async () => {
  await clean();
  const n = talks.HOME_MAX;
  const names = Array.from({ length: n + 1 }, (_, i) => `S${i + 1}`);
  const ids = [];
  for (const name of names) ids.push(await candidate({ name }));
  for (let i = 0; i < n; i++) assert.equal((await talks.saveTalk(ids[i], fields({ public_name: names[i], on_home: true }))).ok, true, names[i]);
  const r = await talks.saveTalk(ids[n], fields({ public_name: names[n], on_home: true }));
  assert.equal(r.ok, false);
  assert.match(r.msg, new RegExp(`Déjà ${n} talks`));
  assert.match(r.msg, /S1\b.*S2\b/s);
  assert.equal(await talks.hasTalk(ids[n]), false, 'nothing saved');
  assert.equal((await talks.saveTalk(ids[0], fields({ public_name: names[0], on_home: true, tagline_fr: 'Changée' }))).ok, true, 'one already there can be saved again');
  await talks.saveTalk(ids[0], fields({ public_name: names[0], on_home: false }));
  assert.equal((await talks.saveTalk(ids[n], fields({ public_name: names[n], on_home: true }))).ok, true);
});

test('home page: refused without a quote; an unpublished talk leaves it', { skip }, async () => {
  await clean();
  const id = await candidate();
  const r = await talks.saveTalk(id, fields({ on_home: true, quote_fr: '', quote_en: '' }));
  assert.equal(r.ok, false);
  assert.match(r.msg, /citation/i);
  const { talkId } = await talks.saveTalk(id, fields({ on_home: true }));
  await talks.saveTalk(id, fields({ on_home: true, published: false }));
  assert.equal((await raw`select on_home from talks where id = ${talkId}`)[0].on_home, 0, 'an unpublished talk does not keep a home slot');
});

test('the talk page has her quote too', { skip }, async () => {
  await clean();
  const { talkId } = await talks.saveTalk(await candidate(), fields());
  assert.equal((await talks.publicTalk(talkId, 'fr')).quote, 'Une phrase forte.');
});

test('home quote: in the asked language, else the other one, with its lang', { skip }, async () => {
  await clean();
  await talks.saveTalk(await candidate(), fields({ quote_fr: '', quote_en: 'A strong line.', on_home: true }));
  const [t] = await talks.homeTestimonials('fr');
  assert.equal(t.quote, 'A strong line.');
  assert.equal(t.lang.quote, 'en');
});

test('home quote: refused over 240 characters, nothing saved', { skip }, async () => {
  await clean();
  const id = await candidate();
  const r = await talks.saveTalk(id, fields({ quote_fr: 'x'.repeat(241) }));
  assert.equal(r.ok, false);
  assert.match(r.msg, /240/);
  assert.equal(await talks.hasTalk(id), false);
  assert.equal((await talks.saveTalk(id, fields({ quote_fr: 'x'.repeat(240) }))).ok, true);
});

test('publicTalk in English for the talk page; null for an unpublished talk', { skip }, async () => {
  await clean();
  const id = await candidate();
  const { talkId } = await talks.saveTalk(id, fields({ published: false, testimonial_en: 'Great.' }));
  assert.equal(await talks.publicTalk(talkId, 'en'), null);
  await talks.saveTalk(id, fields({ testimonial_en: 'Great.' }));
  const t = await talks.publicTalk(talkId, 'en');
  assert.deepEqual({ tagline: t.tagline, testimonial: t.testimonial, summary: t.summary }, { tagline: 'Student', testimonial: 'Great.', summary: 'Résumé public' });
});

test('a talk stays reachable from its fiche (and can be unpublished) after its event is renamed', { skip }, async () => {
  await clean();
  const id = await candidate({ city: 'autre' });
  await raw`update candidates set city_other = 'DevFest Douala 2026' where id = ${id}`;
  const { talkId } = await talks.saveTalk(id, fields());
  await raw`update devfest_events set title = 'DevFest Douala 2026 · Édition 1' where id = ${dla}`;
  const r = await talks.talkForFiche(id);
  assert.equal(r.refusal, null);
  assert.equal(r.talk?.id, talkId);
  assert.equal(r.event?.id, dla);
  const off = await talks.saveTalk(id, fields({ published: false }));
  assert.deepEqual(off, { ok: true, talkId });
  assert.deepEqual(await talks.publicTalks('fr'), []);
  await raw`update devfest_events set title = 'DevFest Douala 2026' where id = ${dla}`;
});

test('publicTalk(0) is no talk, never the first one of the list', { skip }, async () => {
  await clean();
  await talks.saveTalk(await candidate(), fields());
  assert.equal(await talks.publicTalk(0, 'fr'), null);
});

test('a speaker moved off « Jour J » keeps her saved talk in the fiche, off the site, and can unpublish it', { skip }, async () => {
  await clean();
  const id = await candidate();
  const { talkId } = await talks.saveTalk(id, fields());
  await raw`update candidates set status = 'repetition_faite' where id = ${id}`;
  assert.equal(await talks.hasTalk(id), true);
  const r = await talks.talkForFiche(id);
  assert.equal(r.refusal, null);
  assert.equal(r.offStage, true);
  assert.equal(r.talk?.id, talkId);
  assert.deepEqual(await talks.saveTalk(id, fields({ published: false })), { ok: true, talkId });
  assert.equal((await raw`select published from talks where id = ${talkId}`)[0].published, 0);
  assert.equal(await talks.hasTalk(await candidate({ status: 'retenue' })), false);
  assert.equal((await talks.talkForFiche(await candidate({ status: 'retenue' }))).refusal, talks.NOT_ON_STAGE, 'without a saved talk, still closed');
});

test('public talks say in which language each text is shown, the title in the language of her talk', { skip }, async () => {
  await clean();
  const id = await candidate({ lang: 'en', title: 'Cloud security' });
  const { talkId } = await talks.saveTalk(id, fields({ testimonial_fr: '', testimonial_en: 'Great.', summary_fr: 'Résumé', summary_en: '' }));
  const t = await talks.publicTalk(talkId, 'fr');
  assert.deepEqual(t.lang, { title: 'en', tagline: 'fr', summary: 'fr', testimonial: 'en', quote: 'fr' });
});

test('a title translated on the talk: shown on the page of its language, the subject title on the other one', { skip }, async () => {
  await clean();
  const id = await candidate({ lang: 'fr', title: 'Automatiser une tâche' });
  const { talkId } = await talks.saveTalk(id, fields({ title_en: '  Automating a task ' }));
  const en = await talks.publicTalk(talkId, 'en');
  const fr = await talks.publicTalk(talkId, 'fr');
  assert.deepEqual([en.title, en.lang.title], ['Automating a task', 'en']);
  assert.deepEqual([fr.title, fr.lang.title], ['Automatiser une tâche', 'fr']);
  const [row] = await raw`select title_fr, title_en from talks where id = ${talkId}`;
  assert.deepEqual({ ...row }, { title_fr: null, title_en: 'Automating a task' });
  // emptied again: back to the subject title everywhere
  await talks.saveTalk(id, fields());
  assert.equal((await talks.publicTalk(talkId, 'en')).title, 'Automatiser une tâche');
});
