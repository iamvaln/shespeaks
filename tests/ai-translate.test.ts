import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranslation, translateArticle, translationRequest, TRANSLATE_MAX_TOKENS, type TranslationInput } from '../src/lib/ai-translate.ts';

const input: TranslationInput = {
  from: 'fr', to: 'en', title: 'Bilan', lead: 'Deux DevFests.',
  body: '## Les préparatifs\n\n[image 1]\n\nVoir [son talk](/talks/3-raissa).',
  captions: [{ num: 1, text: 'Répétition du 19 novembre' }],
};
const good = { title: 'Review', lead: 'Two DevFests.', body: '## The preparation\n\n[image 1]\n\nSee [her talk](/talks/3-raissa).', captions: [{ num: 1, text: 'Rehearsal on 19 November' }] };
const reply = (body: unknown, stop = 'end_turn') => {
  const sent: Record<string, unknown>[] = [];
  return { sent, client: { messages: { create: async (p: Record<string, unknown>) => { sent.push(p); return { stop_reason: stop, content: [{ type: 'text', text: JSON.stringify(body) }], usage: { input_tokens: 10, output_tokens: 20 } }; } } } };
};

test('the request carries the body verbatim, both languages and the rule on marks', () => {
  const r = translationRequest(input);
  assert.equal(JSON.parse(r.user).body, input.body, 'sent as JSON, unchanged');
  assert.match(r.system, /French/);
  assert.match(r.system, /English/);
  assert.match(r.system, /\[image N\]/);
  assert.equal(r.maxTokens, TRANSLATE_MAX_TOKENS);
});

test('a translation that keeps the marks: no warning; the call is sized for an article', async () => {
  const { sent, client } = reply(good);
  const r = await translateArticle(input, 'claude', { client });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.translation, good);
  assert.deepEqual(r.warnings, []);
  assert.equal(sent[0].max_tokens, 24000);
});

test('a translation that drops an image: parsed, with a warning', async () => {
  const r = await translateArticle(input, 'claude', reply({ ...good, body: '## The preparation\n\nSee [her talk](/talks/3-raissa).' }));
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.warnings, ['L’image 1 manque dans la traduction.']);
});

test('unusable answers: an empty field, an unknown caption, a cut or failing call', async () => {
  assert.deepEqual(await translateArticle(input, 'claude', reply({ ...good, body: ' ' })), { ok: false, reason: 'empty' });
  assert.equal(parseTranslation(JSON.stringify({ ...good, captions: [{ num: 9, text: 'x' }] }), input), null);
  assert.equal(parseTranslation('not json', input), null);
  assert.deepEqual(await translateArticle(input, 'claude', reply(good, 'max_tokens')), { ok: false, reason: 'truncated' });
  const failing = { messages: { create: async () => { throw new Error('boom'); } } };
  assert.equal((await translateArticle(input, 'claude', { client: failing })).ok, false);
});

test('an empty caption in the source may stay empty', () => {
  const i = { ...input, captions: [{ num: 1, text: '' }] };
  assert.deepEqual(parseTranslation(JSON.stringify({ ...good, captions: [{ num: 1, text: '' }] }), i)?.captions, [{ num: 1, text: '' }]);
});

test('a text too long is never sent: no call, a reason the editor can show', async () => {
  const { sent, client } = reply(good);
  const r = await translateArticle({ ...input, body: 'x'.repeat(40_000) }, 'claude', { client });
  assert.deepEqual(r, { ok: false, reason: 'too_long' });
  assert.equal(sent.length, 0);
});
