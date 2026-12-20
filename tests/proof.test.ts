import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO_CACHE, isPublic, langOf, pickLang, talkTitle, programFigures, talkIdFromSlug, talkSlug, type FigureRow } from '../src/lib/proof.ts';

const EVENTS = [
  { id: 1, city: 'yaounde', name: 'Yaoundé', title: 'DevFest Yaoundé 2026', event_date: '2026-11-21' },
  { id: 2, city: 'douala', name: 'Douala', title: 'DevFest Douala 2026', event_date: '2026-11-28' },
  { id: 3, city: 'bamenda', name: 'Bamenda', title: 'DevFest Bamenda', event_date: null },
];
const DONE = '2026-10-10 10:00:00';
const row = (status: string, application_state: string | null, city = 'yaounde', over: Partial<FigureRow> = {}): FigureRow =>
  ({ status, application_state, city, city_other: null, completed_at: DONE, ...over });

/** The 15 fiches of production on 2026-12-07, after the first edition was recorded. */
const SNAPSHOT: FigureRow[] = [
  row('retenue', 'retenue'), // fiche 2, withdrew
  ...['yaounde', 'yaounde', 'yaounde', 'yaounde', 'yaounde', 'douala'].map((c) => row('jour_j', 'retenue', c)),
  row('non_retenue', 'soumise', 'douala'), // fiche 7
  row('diagnostic_recu', 'a_soumettre'), row('diagnostic_recu', 'a_soumettre', 'douala'), row('diagnostic_recu', 'a_soumettre', 'douala'),
  row('sujet_valide', 'a_soumettre'), row('sujet_valide', 'a_soumettre'), row('diagnostic_recu', 'a_soumettre'),
  row('en_cours', null, 'douala', { completed_at: null }), // fiche 6, form never sent
];

test('programme figures: the first edition gives 14 applicants, 8 sent, 7 selected, 6 on stage, 2 events', () => {
  const f = programFigures(SNAPSHOT, EVENTS);
  assert.deepEqual({ applicants: f.applicants, sent: f.sent, selected: f.selected, onStage: f.onStage }, { applicants: 14, sent: 8, selected: 7, onStage: 6 });
  assert.deepEqual(f.events.map((e) => e.name), ['DevFest Yaoundé 2026', 'DevFest Douala 2026']);
  assert.deepEqual(f.events.map((e) => e.id), [1, 2]);
});

test('« Non retenue » never counts as selected, even with a selected application state', () => {
  const f = programFigures([row('non_retenue', 'retenue')], EVENTS);
  assert.equal(f.sent, 1);
  assert.equal(f.selected, 0);
});

test('a candidature submitted then reopened on the platform still counts as sent', () => {
  assert.equal(programFigures([row('candidature_soumise', 'a_soumettre')], EVENTS).sent, 1);
});

test('« Jour J » on an event typed under « Autre »: on stage, but an event only when it matches the calendar', () => {
  const tedx = programFigures([row('jour_j', 'retenue', 'autre', { city_other: 'TEDx Yaoundé' })], EVENTS);
  assert.equal(tedx.onStage, 1);
  assert.deepEqual(tedx.events, []);
  const douala = programFigures([row('jour_j', 'retenue', 'douala'), row('jour_j', 'retenue', 'autre', { city_other: 'DevFest Douala 2026' })], EVENTS);
  assert.deepEqual(douala.events.map((e) => e.id), [2], 'the typed name matches the Douala event, counted once');
});

test('nobody on stage: zero events', () => {
  const f = programFigures([row('retenue', 'retenue')], EVENTS);
  assert.equal(f.onStage, 0);
  assert.deepEqual(f.events, []);
});

test('a talk is public only when published, at « Jour J », with its event in the calendar', () => {
  assert.equal(isPublic({ published: 1, status: 'jour_j', eventExists: true }), true);
  assert.equal(isPublic({ published: true, status: 'jour_j', eventExists: true }), true);
  assert.equal(isPublic({ published: 0, status: 'jour_j', eventExists: true }), false);
  assert.equal(isPublic({ published: 1, status: 'repetition_faite', eventExists: true }), false);
  assert.equal(isPublic({ published: 1, status: 'non_retenue', eventExists: true }), false);
  assert.equal(isPublic({ published: 1, status: 'jour_j', eventExists: false }), false);
});

test('bilingual text: the asked language, else the other one, else nothing', () => {
  assert.equal(pickLang('', 'Hello', 'fr'), 'Hello');
  assert.equal(pickLang('Salut', 'Hello', 'en'), 'Hello');
  assert.equal(pickLang('Salut', null, 'en'), 'Salut');
  assert.equal(pickLang(' Salut ', 'Hello', 'fr'), 'Salut');
  assert.equal(pickLang(' ', null, 'en'), null);
});

test('the language of a bilingual text as shown: the asked one, else the other one, else none', () => {
  assert.equal(langOf('Salut', 'Hello', 'fr'), 'fr');
  assert.equal(langOf('', 'Hello', 'fr'), 'en');
  assert.equal(langOf('Salut', ' ', 'en'), 'fr');
  assert.equal(langOf(null, null, 'en'), null);
});

test('a public stage photo is cached at most five minutes, so unpublishing a talk takes it off quickly', () => {
  const m = /max-age=(\d+)/.exec(PHOTO_CACHE.public);
  assert.ok(m && Number(m[1]) <= 300, PHOTO_CACHE.public);
  assert.equal(PHOTO_CACHE.private, 'private, no-store');
});

test('talk slug: id then the name without accents; the id is what counts', () => {
  assert.equal(talkSlug(3, 'Raïssa Wokmeni'), '3-raissa-wokmeni');
  assert.equal(talkSlug(12, '  Kengne  Naomy! '), '12-kengne-naomy');
  assert.equal(talkSlug(5, ''), '5');
  assert.equal(talkIdFromSlug('3-raissa-wokmeni'), 3);
  assert.equal(talkIdFromSlug('12'), 12);
  assert.equal(talkIdFromSlug('abc'), null);
  assert.equal(talkIdFromSlug('0-x'), null);
});

test('share preview of a talk: absolute portrait URL on the public address, description cut between words', async () => {
  const { shareMeta } = await import('../src/lib/proof.ts');
  const long = 'Un atelier pour créer un flyer professionnel à l’aide d’outils d’IA gratuits et de principes simples de mise en page. Les participants repartent avec un modèle de prompt et une liste de vérification.';
  const m = shareMeta({ title: 'Flyers', name: 'Sophie', slug: '12-flyers', summary: long, testimonial: 'x', portraitId: 7 }, 'https://shespeaks.techiesconnect.org/', 'fr');
  assert.deepEqual(m.title, { absolute: 'Flyers · Sophie · SheSpeaks' });
  assert.deepEqual(m.openGraph.images, ['https://shespeaks.techiesconnect.org/api/talk-photos/7']);
  assert.equal(m.openGraph.url, 'https://shespeaks.techiesconnect.org/talks/12-flyers');
  assert.equal(m.openGraph.siteName, 'SheSpeaks');
  assert.equal(m.openGraph.locale, 'fr_FR');
  assert.equal(m.openGraph.type, 'website');
  assert.ok(m.description.length <= 160);
  assert.ok(m.description.endsWith('…'));
  assert.ok(long.startsWith(m.description.slice(0, -1).trimEnd()), 'cut on a word boundary');
  assert.equal(long.charAt(m.description.length - 1), ' ', 'the next character in the source is a space');
  const short = shareMeta({ title: 'T', name: 'N', slug: '1-t', summary: null, testimonial: 'Merci.', portraitId: null }, 'https://x.org', 'fr');
  assert.equal(short.description, 'Merci.');
  assert.deepEqual(short.openGraph.images, [{ url: 'https://x.org/og/shespeaks.jpg', width: 1200, height: 630, alt: 'SheSpeaks by Techies Connect’ : prends la parole sur les scènes de la tech.' }], 'no portrait: the site default image, with its size and text');
  const en = shareMeta({ title: 'T', name: 'N', slug: '1-t', summary: null, testimonial: 'Thanks.', portraitId: null }, 'https://x.org', 'en');
  assert.equal((en.openGraph.images[0] as { url: string }).url, 'https://x.org/og/shespeaks-en.jpg', 'no portrait, in English: the English default image');
  assert.equal(en.openGraph.locale, 'en_US');
});

test('every page carries the site name, language and the default image with its size', async () => {
  const { siteOpenGraph } = await import('../src/lib/proof.ts');
  const fr = siteOpenGraph('fr', 'https://shespeaks.techiesconnect.org/');
  assert.equal(fr.siteName, 'SheSpeaks');
  assert.equal(fr.type, 'website');
  assert.equal(fr.locale, 'fr_FR');
  assert.deepEqual(fr.images.map((i) => [i.url, i.width, i.height]), [['https://shespeaks.techiesconnect.org/og/shespeaks.jpg', 1200, 630]]);
  assert.ok(fr.images[0].alt.includes('prends la parole'));
  const en = siteOpenGraph('en', 'https://x.org');
  assert.equal(en.locale, 'en_US');
  assert.equal(en.images[0].url, 'https://x.org/og/shespeaks-en.jpg');
  assert.ok(en.images[0].alt.includes('take the floor'));
});

test('talkTitle: the translated title in the asked language, else the subject title in the language of her talk', () => {
  const subject = 'Automatiser une tâche répétitive';
  // nothing translated: the subject title, marked in the language of her talk, in both locales
  assert.deepEqual(talkTitle(subject, 'fr', null, null, 'en'), { title: subject, lang: 'fr' });
  assert.deepEqual(talkTitle(subject, 'fr', '', '  ', 'fr'), { title: subject, lang: 'fr' });
  // an English title for a talk given in French: the English page shows it, the French page keeps the subject title
  assert.deepEqual(talkTitle(subject, 'fr', null, 'Automating a repetitive task', 'en'), { title: 'Automating a repetitive task', lang: 'en' });
  assert.deepEqual(talkTitle(subject, 'fr', null, 'Automating a repetitive task', 'fr'), { title: subject, lang: 'fr' });
  // a title in the talk's own language replaces the subject title
  assert.deepEqual(talkTitle(subject, 'fr', ' Autre titre ', null, 'fr'), { title: 'Autre titre', lang: 'fr' });
  // a talk given in English with only a French title: each page shows its own language
  assert.deepEqual(talkTitle('Using AI', 'en', 'Utiliser l’IA', null, 'fr'), { title: 'Utiliser l’IA', lang: 'fr' });
  assert.deepEqual(talkTitle('Using AI', 'en', 'Utiliser l’IA', null, 'en'), { title: 'Using AI', lang: 'en' });
  // no talk language known: the subject title, unmarked
  assert.deepEqual(talkTitle('Titre', null, null, null, 'en'), { title: 'Titre', lang: null });
  assert.deepEqual(talkTitle(null, null, null, null, 'fr'), { title: '', lang: null });
});
