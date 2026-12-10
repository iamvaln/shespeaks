import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareMarkup, missingImages, parseBody, proposedCaption, safeHref, signature } from '../src/lib/article-markup.ts';

test('paragraphs, heading, quote and image', () => {
  assert.deepEqual(parseBody('Un\ndeux\n\n## Titre\n\n> Elle a dit\n> oui\n\n[image 2]'), [
    { t: 'p', c: [{ t: 'text', v: 'Un deux' }] }, { t: 'h', c: [{ t: 'text', v: 'Titre' }] },
    { t: 'quote', c: [{ t: 'text', v: 'Elle a dit oui' }] }, { t: 'image', num: 2 }]);
});

test('Windows line endings and blank input', () => {
  assert.deepEqual(parseBody('A\r\nB\r\n\r\nC'), [{ t: 'p', c: [{ t: 'text', v: 'A B' }] }, { t: 'p', c: [{ t: 'text', v: 'C' }] }]);
  assert.deepEqual(parseBody('  \n\n '), []);
});

test('an image line splits its paragraph; an image mid-sentence is text', () => {
  assert.deepEqual(parseBody('Avant\n [image 1] \nAprès').map((b) => b.t), ['p', 'image', 'p']);
  assert.deepEqual(parseBody('Voir [image 1] ici'), [{ t: 'p', c: [{ t: 'text', v: 'Voir [image 1] ici' }] }]);
  assert.deepEqual(parseBody('[image 0]'), [{ t: 'p', c: [{ t: 'text', v: '[image 0]' }] }]);
});

test('bold, italic and links; unsafe links and unbalanced marks stay text', () => {
  assert.deepEqual(parseBody('**a** *b* [c](https://x.org) [d](/talks/3-a)')[0], { t: 'p', c: [
    { t: 'strong', c: [{ t: 'text', v: 'a' }] }, { t: 'text', v: ' ' }, { t: 'em', c: [{ t: 'text', v: 'b' }] }, { t: 'text', v: ' ' },
    { t: 'link', href: 'https://x.org', c: [{ t: 'text', v: 'c' }] }, { t: 'text', v: ' ' }, { t: 'link', href: '/talks/3-a', c: [{ t: 'text', v: 'd' }] }] });
  for (const bad of ['[x](javascript:alert(1))', '[x](//evil.org)', '[x](http://a.org)', '**oups', '*oups']) {
    assert.deepEqual(parseBody(bad), [{ t: 'p', c: [{ t: 'text', v: bad }] }], bad);
  }
});

test('bold inside a link label and a link inside bold', () => {
  assert.deepEqual(parseBody('[**a**](/x)')[0], { t: 'p', c: [{ t: 'link', href: '/x', c: [{ t: 'strong', c: [{ t: 'text', v: 'a' }] }] }] });
  assert.deepEqual(parseBody('**voir [ici](/x)**')[0], { t: 'p', c: [{ t: 'strong', c: [{ t: 'text', v: 'voir ' }, { t: 'link', href: '/x', c: [{ t: 'text', v: 'ici' }] }] }] });
});

test('safe link targets', () => {
  assert.equal(safeHref('https://x.org/a?b=1'), 'https://x.org/a?b=1');
  assert.equal(safeHref('/talks/3'), '/talks/3');
  assert.equal(safeHref(' /a '), '/a');
  for (const bad of ['javascript:x', '//evil.org', 'http://a.org', 'mailto:a@b.c', '', 'https://a b', '/\\evil.org', '/a\\b', 'https://user:pw@x.org', '/a\tb', 'https://x.org\u0000']) {
    assert.equal(safeHref(bad), null, JSON.stringify(bad));
  }
});

test('signature: images, links, headings and quotes', () => {
  assert.deepEqual(signature('## A\n\n[image 2]\n\n[x](/b) [y](https://a.org)\n\n[image 1]\n\n> q'), { images: [1, 2], links: ['/b', 'https://a.org'], headings: 1, quotes: 1 });
});

test('markup kept by a translation: no warning; dropped markers: one warning each', () => {
  const fr = '## A\n\n[image 1]\n\nVoir [ici](https://x.org).\n\n> cite';
  assert.deepEqual(compareMarkup(fr, '## A\n\n[image 1]\n\nSee [here](https://x.org).\n\n> quote'), []);
  const w = compareMarkup(fr, 'See here.\n\n> quote');
  assert.equal(w.length, 3); // image 1, the link, the heading
  assert.ok(w.some((x) => x.includes('image 1')));
  assert.ok(compareMarkup('a', 'a\n\n[image 5]').some((x) => x.includes('en trop')));
});

test('images placed in the body that no longer exist', () => {
  assert.deepEqual(missingImages('[image 1]\n\n[image 4]', [1, 2]), [4]);
});

test('a proposed caption replaces the current one, an empty proposal never erases it', () => {
  assert.equal(proposedCaption('Rehearsal', 'Old caption'), 'Rehearsal');
  assert.equal(proposedCaption('', 'Caption she wrote'), 'Caption she wrote');
  assert.equal(proposedCaption('  ', 'Caption she wrote'), 'Caption she wrote');
  assert.equal(proposedCaption(undefined, 'Caption she wrote'), 'Caption she wrote');
});
