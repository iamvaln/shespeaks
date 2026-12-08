// Articles: written by a coach in the admin, shown on /articles, on their own page and in the home page's « À lire » card. Who may see
// what: a published article to anyone, a draft only to a signed-in coach on its own page (never in a list, a card or a share preview).
// The rules themselves are in article-rules.ts.
import { all, get, insert, run } from './db.ts';
import { removeObject } from './storage.ts';
import { langOf, pickLang, talkSlug } from './proof.ts';
import { isWritten, publishRefusal, shareImageId, shownLang, sourceHash, type ArticleText } from './article-rules.ts';
import type { Locale } from './questions.ts';

const NOW = `(now() at time zone 'utc')`;

export interface Article extends ArticleText {
  id: number;
  published: number;
  published_at: string | Date | null;
  translation_basis: string | null;
  updated_at: string | Date;
}
export type ArticleFields = { title_fr: string; title_en: string; lead_fr: string; lead_en: string; body_fr: string; body_en: string };
export type PublicArticle = {
  id: number; slug: string; lang: Locale; sourceLang: Locale; title: string; lead: string; body: string;
  date: string | null; draft: boolean; coverId: number | null; shareImageId: number | null; hasOther: boolean;
  photos: { id: number; num: number; caption: string | null; captionLang: Locale | null }[];
};

export const NOT_FOUND = 'Article introuvable.';

export async function createArticle(sourceLang: Locale): Promise<number> {
  return insert('INSERT INTO articles (source_lang) VALUES (?)', sourceLang);
}

export async function getArticle(id: number): Promise<Article | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  return (await get<Article>('SELECT * FROM articles WHERE id = ?', id)) ?? null;
}

/** For the admin: every article, drafts included, the last edited first. */
export const listArticles = (): Promise<Article[]> => all<Article>('SELECT * FROM articles ORDER BY updated_at DESC, id DESC');

const FIELDS = ['title_fr', 'title_en', 'lead_fr', 'lead_en', 'body_fr', 'body_en'] as const;

/**
 * Saves both languages. A published article keeps a written source (unpublish it first to empty it). When the other language changes
 * and is written, the source it was saved against is remembered, so the admin can tell when the source has moved on since.
 */
export async function saveArticle(id: number, f: ArticleFields): Promise<{ ok: true } | { ok: false; msg: string }> {
  const cur = await getArticle(id);
  if (!cur) return { ok: false, msg: NOT_FOUND };
  const v = (s: string) => s.replace(/\r\n?/g, '\n').trim() || null;
  const next: Article = { ...cur };
  for (const k of FIELDS) next[k] = v(f[k] ?? '');
  if (cur.published) {
    const refusal = publishRefusal(next);
    if (refusal) return { ok: false, msg: `${refusal.replace(' avant de publier.', '')} : un article publié ne peut pas être vidé. Dépublie-le d’abord.` };
  }
  const other: Locale = cur.source_lang === 'fr' ? 'en' : 'fr';
  const otherChanged = (['title', 'lead', 'body'] as const).some((k) => (cur[`${k}_${other}`] ?? null) !== next[`${k}_${other}`]);
  const basis = otherChanged && isWritten(next, other) ? sourceHash(next) : cur.translation_basis;
  await run(
    `UPDATE articles SET title_fr = ?, title_en = ?, lead_fr = ?, lead_en = ?, body_fr = ?, body_en = ?, translation_basis = ?, updated_at = ${NOW} WHERE id = ?`,
    next.title_fr, next.title_en, next.lead_fr, next.lead_en, next.body_fr, next.body_en, basis, id,
  );
  return { ok: true };
}

/** Publishes (refused while the source language is not written) or unpublishes; published_at is the first publication. */
export async function setPublished(id: number, on: boolean): Promise<{ ok: true } | { ok: false; msg: string }> {
  const a = await getArticle(id);
  if (!a) return { ok: false, msg: NOT_FOUND };
  if (on) {
    const refusal = publishRefusal(a);
    if (refusal) return { ok: false, msg: refusal };
  }
  await run(`UPDATE articles SET published = ?, published_at = CASE WHEN ?::int = 1 THEN COALESCE(published_at, ${NOW}) ELSE published_at END, updated_at = ${NOW} WHERE id = ?`,
    on ? 1 : 0, on ? 1 : 0, id);
  return { ok: true };
}

/** The article, its images (rows by cascade) and their files. */
export async function deleteArticle(id: number): Promise<void> {
  const files = await all<{ filename: string }>('SELECT filename FROM article_photos WHERE article_id = ?', id);
  await run('DELETE FROM articles WHERE id = ?', id);
  for (const f of files) await removeObject(f.filename).catch(() => {});
}

type Row = Article & { published_day: string | null };
type PhotoRow = { id: number; article_id: number; num: number; is_cover: number; caption_fr: string | null; caption_en: string | null };

function toPublic(a: Row, photos: PhotoRow[], wanted: Locale): PublicArticle {
  const lang = shownLang(a, wanted);
  const body = a[`body_${lang}`] ?? '';
  const own = photos.filter((p) => p.article_id === a.id).sort((x, y) => x.num - y.num);
  const coverId = own.find((p) => p.is_cover)?.id ?? null;
  return {
    id: a.id,
    slug: talkSlug(a.id, a[`title_${a.source_lang}`] ?? ''),
    lang, sourceLang: a.source_lang,
    title: a[`title_${lang}`] ?? '', lead: a[`lead_${lang}`] ?? '', body,
    date: a.published_day, draft: !a.published, coverId,
    shareImageId: shareImageId(coverId, body, own),
    hasOther: isWritten(a, 'fr') && isWritten(a, 'en'),
    photos: own.map((p) => ({ id: p.id, num: p.num, caption: pickLang(p.caption_fr, p.caption_en, lang), captionLang: langOf(p.caption_fr, p.caption_en, lang) })),
  };
}

async function load(where: string, params: number[], wanted: Locale, limit?: number): Promise<PublicArticle[]> {
  const rows = await all<Row>(
    `SELECT a.*, to_char(a.published_at, 'YYYY-MM-DD') AS published_day FROM articles a WHERE ${where}
      ORDER BY a.published_at DESC NULLS LAST, a.id DESC${limit ? ` LIMIT ${limit}` : ''}`,
    ...params,
  );
  if (!rows.length) return [];
  const photos = await all<PhotoRow>(
    `SELECT id, article_id, num, is_cover, caption_fr, caption_en FROM article_photos WHERE article_id IN (${rows.map(() => '?').join(', ')})`,
    ...rows.map((r) => r.id),
  );
  return rows.map((r) => toPublic(r, photos, wanted));
}

/** Every published article, the most recently published first. */
export const publicArticles = (locale: Locale): Promise<PublicArticle[]> => load('a.published = 1', [], locale);

/** The home page's « À lire » card: the last article published, or null. */
export async function latestArticle(locale: Locale): Promise<PublicArticle | null> {
  return (await load('a.published = 1', [], locale, 1))[0] ?? null;
}

/** An article's own page: published, or a draft when a coach asks (her preview); null otherwise, like an id that does not exist. */
export async function articleForPage(id: number, wanted: Locale, coach: boolean): Promise<PublicArticle | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  return (await load(`a.id = ?${coach ? '' : ' AND a.published = 1'}`, [id], wanted))[0] ?? null;
}
