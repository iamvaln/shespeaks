// What decides how an article is published and shown: when it may be published, which language a visitor reads, when the translation
// may be out of date, and what a shared link shows. Pure, like proof.ts (src/lib/articles.ts loads the rows).
import crypto from 'node:crypto';
import type { Metadata } from 'next';
import type { Locale } from './questions.ts';
import { clip, DEFAULT_SHARE_IMAGE } from './proof.ts';
import { parseBody } from './article-markup.ts';

export { DEFAULT_SHARE_IMAGE };

export type ArticleText = {
  source_lang: Locale;
  title_fr: string | null; title_en: string | null;
  lead_fr: string | null; lead_en: string | null;
  body_fr: string | null; body_en: string | null;
};

const field = (a: ArticleText, name: 'title' | 'lead' | 'body', lang: Locale): string => (a[`${name}_${lang}`] ?? '').trim();

/** A language is written when its title, chapô and body all are: never a mix of fields from both languages on one page. */
export const isWritten = (a: ArticleText, lang: Locale): boolean => !!(field(a, 'title', lang) && field(a, 'lead', lang) && field(a, 'body', lang));

/** Why it cannot be published yet, or null: only the source language is needed (the other one and the cover are optional). */
export function publishRefusal(a: ArticleText): string | null {
  return isWritten(a, a.source_lang) ? null : `Écris le titre, le chapô et le texte en ${a.source_lang === 'en' ? 'anglais' : 'français'} avant de publier.`;
}

/** The language a visitor reads: the one wanted when it is written, else the source. */
export const shownLang = (a: ArticleText, wanted: Locale): Locale => (isWritten(a, wanted) ? wanted : a.source_lang);

/** `?lang=` of an article's address: fr or en, anything else ignored. */
export const langParam = (v: string | string[] | undefined): Locale | null => (v === 'fr' || v === 'en' ? v : null);

/** A fingerprint of the source text (title, chapô, body), kept when the other language is saved. */
export function sourceHash(a: ArticleText): string {
  const l = a.source_lang;
  return crypto.createHash('sha256').update(JSON.stringify([field(a, 'title', l), field(a, 'lead', l), field(a, 'body', l)])).digest('hex');
}

/** The other language is written but was saved against a source text that has changed since. */
export function translationStale(a: ArticleText & { translation_basis: string | null }): boolean {
  const other: Locale = a.source_lang === 'fr' ? 'en' : 'fr';
  return isWritten(a, other) && a.translation_basis !== sourceHash(a);
}

/** The image of a shared link: the cover, else the first image placed in the body that still exists, else none (the site default). */
export function shareImageId(coverId: number | null, body: string, photos: { id: number; num: number }[]): number | null {
  if (coverId) return coverId;
  for (const b of parseBody(body)) {
    const p = b.t === 'image' ? photos.find((x) => x.num === b.num) : undefined;
    if (p) return p.id;
  }
  return null;
}

/**
 * Title, description, image and addresses of an article page when its link is shared. The address carries `?lang=`, so a post in
 * English shows the English preview whatever the crawler's language; the image is absolute on the public address.
 */
export function articleShareMeta(x: { title: string; lead: string; imageId: number | null; slug: string; lang: Locale; hasOther: boolean }, appUrl: string): Metadata {
  const base = appUrl.replace(/\/+$/, '');
  const description = clip(x.lead, 160);
  const at = (l: Locale) => `${base}/articles/${x.slug}?lang=${l}`;
  return {
    title: { absolute: `${x.title} · SheSpeaks` },
    description,
    openGraph: {
      type: 'article', title: x.title, description, locale: x.lang === 'en' ? 'en_US' : 'fr_FR',
      images: [x.imageId ? `${base}/api/article-photos/${x.imageId}` : `${base}${DEFAULT_SHARE_IMAGE}`],
    },
    alternates: { canonical: at(x.lang), languages: x.hasOther ? { fr: at('fr'), en: at('en') } : undefined },
  };
}
