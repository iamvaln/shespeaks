// The translation an article's editor proposes: the source language's title, chapô, body and captions, rendered in the other language
// with the same marks. It only fills the form: nothing is saved until the coach has read it and saves. Same providers and failure
// reasons as the subject suggestions; pure of any framework or database import, like ai-subject.ts.
import { callClaude, callOpenAI, type AiClient, type AiFailure, type AiProvider, type FetchLike, type ModelRequest } from './ai-topics.ts';
import { compareMarkup } from './article-markup.ts';
import type { Locale } from './questions.ts';

export const TRANSLATE_MAX_TOKENS = 24000; // an article of about 2,000 words, with room for the model's own thinking
export const TRANSLATE_TIMEOUT_MS = 120_000;
/** Longest text sent (title, chapô, body and captions together): about 5,000 words, well past an article, never a whole book. */
export const TRANSLATE_MAX_CHARS = 30_000;

export type TranslationInput = { from: Locale; to: Locale; title: string; lead: string; body: string; captions: { num: number; text: string }[] };
export type Translation = { title: string; lead: string; body: string; captions: { num: number; text: string }[] };
export type TranslateResult =
  | { ok: true; translation: Translation; warnings: string[]; model: string; inputTokens: number; outputTokens: number }
  | { ok: false; reason: AiFailure | 'too_long'; detail?: string };

const NAME: Record<Locale, string> = { fr: 'French', en: 'English' };

function schema() {
  return {
    type: 'object',
    properties: {
      title: { type: 'string' },
      lead: { type: 'string' },
      body: { type: 'string' },
      captions: { type: 'array', items: { type: 'object', properties: { num: { type: 'integer' }, text: { type: 'string' } }, required: ['num', 'text'], additionalProperties: false } },
    },
    required: ['title', 'lead', 'body', 'captions'],
    additionalProperties: false,
  };
}

export function translationRequest(i: TranslationInput): ModelRequest {
  const system = [
    `You translate an article of SheSpeaks' public website from ${NAME[i.from]} to ${NAME[i.to]}. SheSpeaks prepares women in tech to speak on tech stages.`,
    'The body uses a few marks that must survive exactly: a line starting with "## " is a heading, a line starting with "> " is a quote,',
    'a line holding only "[image N]" places image N (keep it as is, on its own line, in the same place), **bold**, *italic*,',
    'and [label](target) links: translate the label, never the target. Keep the blank lines between paragraphs.',
    'Translate faithfully: add nothing, remove nothing, do not summarise. Keep the names of people, events and companies. Keep the tone.',
    'Captions are given with their image number: return one translated caption per number given, empty when the original is empty.',
    'Answer with the JSON object only.',
  ].join('\n');
  const user = JSON.stringify({ title: i.title, lead: i.lead, body: i.body, captions: i.captions });
  return { system, user, schema: schema(), maxTokens: TRANSLATE_MAX_TOKENS };
}

/** The model's text → a translation, or null when unusable: not the schema, a field empty while the original has one, a caption missing or unknown. */
export function parseTranslation(text: string, i: TranslationInput): Translation | null {
  let d: unknown;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== 'object') return null;
  const o = d as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : null);
  const [title, lead, body] = [str(o.title), str(o.lead), str(o.body)];
  if (title === null || lead === null || body === null) return null;
  if ((i.title.trim() && !title) || (i.lead.trim() && !lead) || (i.body.trim() && !body)) return null;
  if (!Array.isArray(o.captions)) return null;
  const captions: Translation['captions'] = [];
  for (const c of o.captions as unknown[]) {
    const x = c as Record<string, unknown>;
    const src = i.captions.find((s) => s.num === x?.num);
    const t = str(x?.text);
    if (!src || t === null) return null;
    captions.push({ num: src.num, text: t });
  }
  if (i.captions.some((s) => s.text.trim() && !captions.find((c) => c.num === s.num)?.text)) return null;
  return { title, lead, body, captions };
}

/** Never throws: a reason the editor can show, and the form untouched. */
/**
 * Whether the press is given back: only when the model never worked on the request (an outage, an overload, a refused connection). A
 * timeout is not: the model may have written, and billed, the whole answer while we stopped waiting.
 */
export const refundable = (r: TranslateResult): boolean => !r.ok && r.reason === 'failed' && r.detail !== 'timeout';

export async function translateArticle(i: TranslationInput, provider: AiProvider, opts: { client?: AiClient; fetchFn?: FetchLike } = {}): Promise<TranslateResult> {
  const size = i.title.length + i.lead.length + i.body.length + i.captions.reduce((n, c) => n + c.text.length, 0);
  if (size > TRANSLATE_MAX_CHARS) return { ok: false, reason: 'too_long' };
  const req = translationRequest(i);
  const raw = provider === 'openai' ? await callOpenAI(req, opts.fetchFn, TRANSLATE_TIMEOUT_MS) : await callClaude(req, opts.client, TRANSLATE_TIMEOUT_MS);
  if (!raw.ok) return { ok: false, reason: raw.reason, ...(raw.detail ? { detail: raw.detail } : {}) };
  const translation = parseTranslation(raw.text, i);
  if (!translation) return { ok: false, reason: 'empty' };
  return { ok: true, translation, warnings: compareMarkup(i.body, translation.body), model: raw.model, inputTokens: raw.inputTokens, outputTokens: raw.outputTokens };
}
