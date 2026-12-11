import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DICT } from '../src/lib/i18n.ts';

const plain = (s: string) => s.replace(/[  ]/g, ' ');

test('figures band: title, the four figures and the events figure, in French and English', () => {
  const fr = DICT.fr.home.proof;
  const en = DICT.en.home.proof;
  assert.equal(plain(fr.eyebrow), 'Ce qu’on a déjà fait');
  assert.equal(plain(fr.title(6)), '6 femmes préparées par SheSpeaks sont déjà montées sur scène');
  assert.equal(en.title(6), '6 women prepared by SheSpeaks have already taken the stage');
  assert.deepEqual(fr.figures.map((f) => f[0]), ['postulantes', 'candidatures envoyées', 'retenues', 'sur scène']);
  assert.deepEqual(en.figures.map((f) => f[0]), ['applicants', 'applications sent', 'selected', 'on stage']);
  // the events are a fifth figure, never a list of names (it would not scale, and would read as a DevFest programme)
  assert.equal('events' in fr, false);
  assert.deepEqual([fr.eventsFigure.what(1), fr.eventsFigure.what(2), plain(fr.eventsFigure.how)], ['événement', 'événements', 'où elles ont pris la parole']);
  assert.deepEqual([en.eventsFigure.what(1), en.eventsFigure.what(2), en.eventsFigure.how], ['event', 'events', 'where they took the stage']);
});

test('testimonials and the « Talks » link, in French and English', () => {
  assert.equal(DICT.fr.home.voices.eyebrow, 'Elles racontent');
  assert.equal(DICT.en.home.voices.eyebrow, 'In their words');
  assert.equal(DICT.fr.home.voices.all, 'Voir tous les talks');
  assert.equal(DICT.en.home.voices.all, 'See all talks');
  assert.equal(DICT.fr.home.nav.talks, 'Talks');
  assert.equal(DICT.en.home.nav.talks, 'Talks');
});

test('Talks pages: titles, empty state and talk page headings, in French and English', () => {
  const fr = DICT.fr.talks;
  const en = DICT.en.talks;
  assert.equal(fr.title, 'Les talks');
  assert.equal(en.title, 'Talks');
  assert.equal(fr.lead, 'Les talks donnés par les femmes accompagnées par SheSpeaks.');
  assert.equal(en.lead, 'Talks given by women supported by SheSpeaks.');
  assert.equal(fr.empty, 'Les premiers talks arrivent bientôt.');
  assert.equal(en.empty, 'The first talks are coming soon.');
  assert.deepEqual([fr.summary, fr.testimonial, fr.photos, fr.back], ['Le talk', 'Son témoignage', 'Sur scène', 'Tous les talks']);
  assert.deepEqual([en.summary, en.testimonial, en.photos, en.back], ['The talk', 'In her words', 'On stage', 'All talks']);
});

test('full-size photo: its name says which one, in French and English', () => {
  assert.equal(plain(DICT.fr.talks.photo(2, 5)), 'Photo 2 sur 5');
  assert.equal(DICT.en.talks.photo(2, 5), 'Photo 2 of 5');
});

test('articles: the « À lire » card and the articles pages, in French and English', () => {
  assert.deepEqual([DICT.fr.home.read.eyebrow, plain(DICT.fr.home.read.cta)], ['À lire', 'Lire l’article']);
  assert.deepEqual([DICT.en.home.read.eyebrow, DICT.en.home.read.cta], ['Read', 'Read the article']);
  const fr = DICT.fr.articles;
  const en = DICT.en.articles;
  assert.equal(fr.title, 'Articles');
  assert.equal(en.title, 'Articles');
  assert.equal(plain(fr.lead), 'Ce que SheSpeaks raconte de ses éditions et de ses speakeuses.');
  assert.equal(en.lead, 'What SheSpeaks has to say about its editions and its speakers.');
  assert.equal(plain(fr.empty), 'Les premiers articles arrivent bientôt.');
  assert.equal(en.empty, 'The first articles are coming soon.');
  assert.deepEqual([plain(fr.by), en.by], ['L’équipe SheSpeaks', 'The SheSpeaks team']);
  assert.deepEqual([fr.inOther.fr, fr.inOther.en, en.inOther.fr, en.inOther.en], ['Article en français', 'Article en anglais', 'Article in French', 'Article in English']);
  assert.deepEqual([fr.back, en.back], ['Tous les articles', 'All articles']);
  assert.deepEqual([DICT.fr.home.nav.articles, DICT.en.home.nav.articles], ['Articles', 'Articles']);
});

test('hero tagline, in French and English', () => {
  assert.equal(DICT.fr.home.hero.eyebrow, 'Accompagner les futures générations de femmes');
  assert.equal(DICT.en.home.hero.eyebrow, 'Supporting future generations of women');
});

test('privacy copy: contact, retention, backups, law, in both languages', async () => {
  const { SCREENS } = await import('../src/lib/questions.ts');
  const fr = DICT.fr.privacy;
  const en = DICT.en.privacy;
  for (const p of [fr, en]) {
    assert.equal(p.sections.length, 9);
    for (const s of p.sections) assert.ok(s.h.trim() && s.p.length && s.p.every((x) => x.trim()), s.h);
  }
  const all = (p: typeof fr) => plain(p.sections.flatMap((s) => [s.h, ...s.p]).join('\n'));
  for (const t of ['shespeaks@techiesconnect.org', '5 ans après ta dernière édition', 'sous 8 semaines', 'sous 30 jours', 'loi n° 2024/017 du 23 décembre 2024']) assert.ok(all(fr).includes(t), t);
  for (const t of ['shespeaks@techiesconnect.org', '5 years after your last edition', 'within 8 weeks', 'within 30 days', 'Law No. 2024/017 of 23 December 2024']) assert.ok(all(en).includes(t), t);
  assert.deepEqual([fr.footer, en.footer, DICT.fr.home.nav.privacy, DICT.en.home.nav.privacy], ['Confidentialité', 'Privacy', 'Confidentialité', 'Privacy']);
  // where topic ideas come from: named, without the word « AI » (her rule for everything candidates read)
  assert.ok(all(fr).includes('un prestataire technique aux États-Unis (Anthropic ou OpenAI)'));
  assert.ok(all(en).includes('a technical provider in the United States (Anthropic or OpenAI)'));
  // what the page says matches what the code does: both features that send her topic, names not guaranteed out of free text,
  // the photo collected before the box is ticked, what the team writes about her
  for (const t of ['idées de sujets ou de l’aide pour améliorer ton sujet', 'ton sujet (titre, résumé, idées clés)', 'Nous n’envoyons pas ton nom, ton numéro ni ton email', 'Elle n’est montrée sur le site que si tu coches la case', 'les notes des coachs', 'les photos prises sur scène']) assert.ok(all(fr).includes(t), t);
  for (const t of ['topic ideas or for help improving your topic', 'your topic (title, summary, key ideas)', 'We don’t send your name, your number or your email', 'It is shown on the site only if you tick the box', 'the coaches’ notes', 'the photos taken on stage']) assert.ok(all(en).includes(t), t);
  for (const t of ['Jamais ton nom', 'Never your name', 'seulement si tu choisis d’en envoyer une et coches', 'only if you choose to send one and tick']) assert.ok(!all(fr).includes(t) && !all(en).includes(t), t);
  const t5 = SCREENS.diag2.questions.find((q) => q.code === 'T5')!;
  assert.equal(plain(t5.help!.fr), 'Si tu réponds oui ou peut-être, l’équipe SheSpeaks pourra te recontacter pour te proposer d’accompagner une candidate. Tu resteras libre d’accepter ou non.');
  assert.equal(t5.help!.en, 'If you answer yes or maybe, the SheSpeaks team may contact you to suggest supporting a candidate. You’ll always be free to say no.');
});
