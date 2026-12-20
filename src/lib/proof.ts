// The public proof of activity: the programme's figures, who may be shown, bilingual texts and talk addresses. Pure, so the rules are tested
// without a database (src/lib/talks.ts loads the rows).
import { STATUS_PATH } from './status.ts';
import { eventName, findEvent } from './data.ts';
import type { Locale } from './questions.ts';

export type FigureRow = { status: string; completed_at: string | Date | null; application_state: string | null; city: string | null; city_other: string | null };
export type FigureEvent = { id: number; city: string; name: string; title: string | null; event_date: string | null };
export type Figures = { applicants: number; sent: number; selected: number; onStage: number; events: { id: number; name: string; date: string | null }[] };

const rank = (s: string) => STATUS_PATH.indexOf(s);

/**
 * The programme's figures, cumulated over every fiche (published or not: they are only numbers).
 * Sent: her application went to the organisers (its state says so, or her status reached « Candidature soumise »), even if the exchanges
 * were reopened since. Selected: never « Non retenue ». Events: the calendar events where at least one of them was on stage; an event
 * typed under « Autre » counts only when it matches one of them, and its free text is never returned.
 */
export function programFigures(rows: FigureRow[], events: FigureEvent[]): Figures {
  const sentRank = rank('candidature_soumise');
  const selectedRank = rank('retenue');
  const onStage = rows.filter((r) => r.status === 'jour_j');
  const seen = new Map<number, FigureEvent>();
  for (const r of onStage) {
    const e = findEvent(r, events);
    if (e) seen.set(e.id, e);
  }
  return {
    applicants: rows.filter((r) => r.completed_at).length,
    sent: rows.filter((r) => r.application_state === 'soumise' || r.application_state === 'retenue' || rank(r.status) >= sentRank).length,
    selected: rows.filter((r) => r.status !== 'non_retenue' && (r.application_state === 'retenue' || rank(r.status) >= selectedRank)).length,
    onStage: onStage.length,
    events: [...seen.values()]
      .sort((a, b) => (a.event_date ?? '9999').localeCompare(b.event_date ?? '9999') || eventName(a).localeCompare(eventName(b)))
      .map((e) => ({ id: e.id, name: eventName(e), date: e.event_date })),
  };
}

/** Nothing about a speaker is public unless the coach published her talk, she is at « Jour J » and the talk's event is in the calendar. */
export const isPublic = (t: { published: number | boolean; status: string; eventExists: boolean }): boolean =>
  !!t.published && t.status === 'jour_j' && t.eventExists;

/** A text typed in both languages: the asked one, else the other one, else null. */
export function pickLang(fr: string | null | undefined, en: string | null | undefined, locale: Locale): string | null {
  const [first, second] = locale === 'en' ? [en, fr] : [fr, en];
  return first?.trim() || second?.trim() || null;
}

/** The language pickLang shows: the asked one when it has text, else the other one, else none (for the `lang` attribute). */
export function langOf(fr: string | null | undefined, en: string | null | undefined, locale: Locale): Locale | null {
  const other: Locale = locale === 'en' ? 'fr' : 'en';
  const has = (l: Locale) => !!(l === 'fr' ? fr : en)?.trim();
  return has(locale) ? locale : has(other) ? other : null;
}

/**
 * The title of a talk on a public page. The subject title is in the language of her talk; a title written on the talk (FR or EN) wins in
 * its own language. The asked language first, then the other one, as pickLang does, with the language shown for the `lang` attribute.
 */
export function talkTitle(subject: string | null | undefined, talkLanguage: Locale | null, fr: string | null | undefined, en: string | null | undefined, locale: Locale): { title: string; lang: Locale | null } {
  const own = subject?.trim() || null;
  if (!fr?.trim() && !en?.trim()) return { title: own ?? '', lang: own ? talkLanguage : null };
  const byLang = { fr: fr?.trim() || (talkLanguage === 'fr' ? own : null), en: en?.trim() || (talkLanguage === 'en' ? own : null) };
  const lang = langOf(byLang.fr, byLang.en, locale);
  return { title: pickLang(byLang.fr, byLang.en, locale) ?? '', lang };
}

/** Cache of a stage photo: short when public, so a talk unpublished leaves browsers and proxies within minutes; never for a coach preview. */
export const PHOTO_CACHE = { public: 'public, max-age=300', private: 'private, no-store' } as const;

/** « 3-raissa-wokmeni »: the id makes the address, the name only makes it readable. */
export function talkSlug(id: number, publicName: string): string {
  const words = publicName.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return words ? `${id}-${words}` : String(id);
}

export function talkIdFromSlug(slug: string): number | null {
  const m = /^(\d+)(?:-|$)/.exec(slug);
  const id = m ? Number(m[1]) : 0;
  return id > 0 ? id : null;
}

/** Cuts a text at most `max` characters long, between two words, with an ellipsis when something was left out. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The site's share image, in the page's language, for any page without one of its own (static files, 1200 × 630, scripts/og-image.mjs). */
export const defaultShareImage = (locale: Locale): string => (locale === 'en' ? '/og/shespeaks-en.jpg' : '/og/shespeaks.jpg');

const SHARE_ALT: Record<Locale, string> = {
  fr: 'SheSpeaks by Techies Connect’ : prends la parole sur les scènes de la tech.',
  en: 'SheSpeaks by Techies Connect’: take the floor on tech stages.',
};

/**
 * What every shared page says about the site (name, language, type) and the default image with its size and text, so LinkedIn and
 * WhatsApp draw the card without fetching the image first. A page that sets its own `openGraph` spreads this first: Next.js replaces
 * the layout's `openGraph` whole, it does not merge it.
 */
export function siteOpenGraph(locale: Locale, appUrl: string) {
  const base = appUrl.replace(/\/+$/, '');
  return {
    type: 'website' as const,
    siteName: 'SheSpeaks',
    locale: locale === 'en' ? 'en_US' : 'fr_FR',
    images: [{ url: `${base}${defaultShareImage(locale)}`, width: 1200, height: 630, alt: SHARE_ALT[locale] }],
  };
}

/**
 * Title, description and image of a talk page when its link is shared (WhatsApp, LinkedIn). The portrait URL is absolute on the public
 * address: a relative one would be resolved against the server's own localhost and show no image.
 */

export function shareMeta(t: { title: string; name: string; slug: string; summary: string | null; testimonial: string | null; portraitId: number | null }, appUrl: string, locale: Locale) {
  const title = `${t.title} · ${t.name}`;
  const description = clip(t.summary ?? t.testimonial ?? '', 160);
  const base = appUrl.replace(/\/+$/, '');
  const site = siteOpenGraph(locale, base);
  const images = t.portraitId ? [`${base}/api/talk-photos/${t.portraitId}`] : site.images;
  return { title: { absolute: `${title} · SheSpeaks` }, description, openGraph: { ...site, title, description, url: `${base}/talks/${t.slug}`, images } };
}
