import { test } from 'node:test';
import assert from 'node:assert/strict';
import { articleShareMeta, isWritten, langParam, publishRefusal, shareImageId, shownLang, sourceHash, translationStale, type ArticleText } from '../src/lib/article-rules.ts';

const fr = (over: Partial<ArticleText> = {}): ArticleText => ({
  source_lang: 'fr', title_fr: 'Bilan', lead_fr: 'Deux DevFests.', body_fr: 'Texte.', title_en: null, lead_en: null, body_en: null, ...over,
});

test('publishing needs the title, chapô and body of the source language', () => {
  assert.equal(publishRefusal(fr()), null);
  assert.equal(publishRefusal(fr({ lead_fr: '  ' })), 'Écris le titre, le chapô et le texte en français avant de publier.');
  const en = fr({ source_lang: 'en', title_en: 'Review', lead_en: 'Two.', body_en: null });
  assert.equal(publishRefusal(en), 'Écris le titre, le chapô et le texte en anglais avant de publier.');
  assert.equal(publishRefusal({ ...en, body_en: 'Text.' }), null);
  assert.equal(isWritten(fr(), 'en'), false);
});

test('the language shown: the wanted one when written, else the source', () => {
  assert.equal(shownLang(fr(), 'en'), 'fr');
  assert.equal(shownLang(fr({ title_en: 'R', lead_en: 'L', body_en: 'B' }), 'en'), 'en');
  assert.equal(shownLang(fr({ title_en: 'R', lead_en: 'L', body_en: '' }), 'en'), 'fr', 'never a mix of fields');
});

test('?lang: fr or en only', () => {
  assert.equal(langParam('en'), 'en');
  assert.equal(langParam('fr'), 'fr');
  assert.equal(langParam('de'), null);
  assert.equal(langParam(['en', 'fr']), null);
  assert.equal(langParam(undefined), null);
});

test('a translation is stale once the source changed after it was saved', () => {
  const a = fr({ title_en: 'R', lead_en: 'L', body_en: 'B' });
  assert.equal(translationStale({ ...fr(), translation_basis: null }), false, 'no other language');
  assert.equal(translationStale({ ...a, translation_basis: sourceHash(a) }), false);
  assert.equal(translationStale({ ...a, body_fr: 'Autre texte.', translation_basis: sourceHash(a) }), true);
  assert.equal(translationStale({ ...a, body_en: 'Changed.', translation_basis: sourceHash(a) }), false, 'only the source counts');
});

test('share image: the cover, else the first image placed in the body that exists, else none', () => {
  assert.equal(shareImageId(5, '[image 3]', [{ id: 8, num: 3 }]), 5);
  assert.equal(shareImageId(null, 'x\n\n[image 3]\n\n[image 2]', [{ id: 9, num: 2 }, { id: 8, num: 3 }]), 8);
  assert.equal(shareImageId(null, '[image 7]\n\n[image 2]', [{ id: 9, num: 2 }]), 9);
  assert.equal(shareImageId(null, '[image 7]', [{ id: 9, num: 2 }]), null);
});

test('share preview of an article: absolute image or the site default, a canonical address per language', () => {
  const lead = 'Deux DevFests, sept speakeuses retenues, six sur scène : ce que la première édition de SheSpeaks nous a appris sur la préparation, le trac et la place des femmes sur les scènes tech.';
  const m = articleShareMeta({ title: 'Bilan', lead, imageId: null, slug: '1-bilan', lang: 'en', hasOther: false }, 'https://x.org/');
  assert.deepEqual(m.title, { absolute: 'Bilan · SheSpeaks' });
  assert.ok(String(m.description).length <= 160 && String(m.description).endsWith('…'));
  assert.equal((m.openGraph as { images: { url: string }[] }).images[0].url, 'https://x.org/og/shespeaks-en.jpg', 'an English page: the English default image');
  const og = m.openGraph as { type: string; siteName: string; locale: string; url: string };
  assert.deepEqual([og.type, og.siteName, og.locale, og.url], ['article', 'SheSpeaks', 'en_US', 'https://x.org/articles/1-bilan?lang=en']);
  const frNoImage = articleShareMeta({ title: 'Bilan', lead, imageId: null, slug: '1-bilan', lang: 'fr', hasOther: false }, 'https://x.org/');
  assert.equal((frNoImage.openGraph as { images: { url: string }[] }).images[0].url, 'https://x.org/og/shespeaks.jpg', 'a French page: the French default image');
  assert.equal(m.alternates?.canonical, 'https://x.org/articles/1-bilan?lang=en');
  assert.equal(m.alternates?.languages, undefined);
  const both = articleShareMeta({ title: 'B', lead: 'L', imageId: 4, slug: '1-b', lang: 'fr', hasOther: true }, 'https://x.org');
  assert.deepEqual((both.openGraph as { images: string[] }).images, ['https://x.org/api/article-photos/4']);
  assert.deepEqual(both.alternates?.languages, { fr: 'https://x.org/articles/1-b?lang=fr', en: 'https://x.org/articles/1-b?lang=en' });
});
