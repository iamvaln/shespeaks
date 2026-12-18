// Talks shown on the public site: the programme's figures, the « Sur le site » block of a fiche, and the public lists. Who may be shown is
// decided by isPublic (src/lib/proof.ts); PUBLIC_TALK_WHERE is the same rule in SQL, shared with the public photo route.
import { all, get, insert } from './db.ts';
import { findEvent, getCandidate, listEvents, eventName, type Candidate, type EventRow, type Subject } from './data.ts';
import { isPublic, langOf, pickLang, programFigures, talkSlug, talkTitle, type FigureRow, type Figures } from './proof.ts';
import type { Locale } from './questions.ts';

const NOW = `(now() at time zone 'utc')`;

export interface Talk {
  id: number;
  candidate_id: number;
  event_id: number;
  published: number;
  published_at: string | Date | null;
  public_name: string | null;
  /** The public title, when it differs from the subject title or translates it. */
  title_fr: string | null; title_en: string | null;
  tagline_fr: string | null; tagline_en: string | null;
  summary_fr: string | null; summary_en: string | null;
  testimonial_fr: string | null; testimonial_en: string | null;
  quote_fr: string | null; quote_en: string | null;
  on_home: number;
}
export type TalkFields = {
  published: boolean; public_name: string; title_fr: string; title_en: string;
  tagline_fr: string; tagline_en: string; summary_fr: string; summary_en: string; testimonial_fr: string; testimonial_en: string;
  quote_fr: string; quote_en: string;
  /** Among the (at most HOME_MAX) talks of the home page. Kept only while the talk is published. */
  on_home: boolean;
};
export type PublicTalk = {
  id: number; slug: string; name: string; tagline: string | null; title: string; summary: string | null; testimonial: string | null;
  /** One or two sentences of her testimonial, for the home page. */
  quote: string | null;
  onHome: boolean;
  event: { id: number; name: string; date: string | null }; portraitId: number | null; photoIds: number[];
  /** The language each text is shown in (the other one when the asked one is empty), for the `lang` attribute. */
  lang: { title: Locale | null; tagline: Locale | null; summary: Locale | null; testimonial: Locale | null; quote: Locale | null };
};

/** A talk row `t`, its candidate `c` and its event `e` (joined): public only when published, at « Jour J ». The join keeps the event rule. */
export const PUBLIC_TALK_WHERE = `t.published = 1 AND c.status = 'jour_j'`;

/** The programme's figures, or null when nobody is on stage yet or the database fails (the home page then shows no band, never an error). */
export async function loadFigures(): Promise<Figures | null> {
  try {
    const [rows, events] = await Promise.all([
      all<FigureRow>('SELECT c.status, c.completed_at, s.application_state, c.city, c.city_other FROM candidates c LEFT JOIN subjects s ON s.candidate_id = c.id'),
      listEvents(),
    ]);
    const f = programFigures(rows, events);
    return f.onStage > 0 ? f : null;
  } catch (e) {
    console.error('[proof] figures unavailable:', e instanceof Error ? e.message : e);
    return null;
  }
}

export const NOT_ON_STAGE = 'Le bloc « Sur le site » s’ouvre quand elle est à « Jour J ».';
/** Longest home quote: one or two sentences, a few lines on a card. */
export const QUOTE_MAX = 240;
/** Talks on the home page at once: the coach chooses them. */
export const HOME_MAX = 12; // a slider on the home page: every talk of an edition fits (the first one had six)

export const NO_EVENT = 'Son événement n’est pas dans le calendrier : il doit y être ajouté avant que son talk puisse être publié.';

/** Whether « Sur le site » has something saved for her (the tab then stays, even off « Jour J »). */
export async function hasTalk(candidateId: number): Promise<boolean> {
  return !!(await get<{ id: number }>('SELECT id FROM talks WHERE candidate_id = ? LIMIT 1', candidateId));
}

/**
 * The talk of a fiche for its event, or why « Sur le site » is closed. A talk already saved stays open after she left « Jour J »
 * (`offStage`): the site no longer shows it, and the coach must still be able to unpublish it.
 */
export async function talkForFiche(candidateId: number): Promise<{ talk: Talk | null; event: EventRow | null; candidate: Candidate | null; refusal: string | null; offStage: boolean }> {
  const candidate = (await getCandidate(candidateId)) ?? null;
  if (!candidate) return { talk: null, event: null, candidate, refusal: 'Fiche introuvable.', offStage: false };
  const events = await listEvents();
  // a talk already saved keeps its event, even when the event was renamed since (her « Autre » text no longer matches): the coach must
  // always be able to reach it, if only to unpublish it
  const saved = (await get<Talk>('SELECT * FROM talks WHERE candidate_id = ? ORDER BY id LIMIT 1', candidateId)) ?? null;
  const savedEvent = saved ? events.find((e) => e.id === saved.event_id) ?? null : null;
  const offStage = candidate.status !== 'jour_j';
  if (offStage) {
    return saved && savedEvent ? { talk: saved, event: savedEvent, candidate, refusal: null, offStage }
      : { talk: null, event: savedEvent ?? findEvent(candidate, events), candidate, refusal: NOT_ON_STAGE, offStage };
  }
  const event = savedEvent || findEvent(candidate, events);
  if (!event) return { talk: null, event: null, candidate, refusal: NO_EVENT, offStage };
  const talk = saved && saved.event_id === event.id ? saved : null;
  return { talk, event, candidate, refusal: null, offStage };
}

/** What a talk not saved yet starts with: her name, and the abstract of her subject in the language of her talk. */
export function newTalkDefaults(c: Pick<Candidate, 'name' | 'talk_language'>, s: Pick<Subject, 'abstract'> | undefined): { public_name: string; summary_fr: string; summary_en: string } {
  const abstract = s?.abstract?.trim() ?? '';
  const en = c.talk_language === 'en';
  return { public_name: c.name?.trim() ?? '', summary_fr: en ? '' : abstract, summary_en: en ? abstract : '' };
}

/** Saves « Sur le site » (one talk per speaker and event); published_at is the first time it was published. */
export async function saveTalk(candidateId: number, f: TalkFields): Promise<{ ok: true; talkId: number } | { ok: false; msg: string }> {
  const { event, refusal } = await talkForFiche(candidateId);
  if (refusal || !event) return { ok: false, msg: refusal ?? NO_EVENT };
  const name = f.public_name.trim();
  if (f.published && !name) return { ok: false, msg: 'Indique son nom public avant de publier.' };
  if ([f.quote_fr, f.quote_en].some((q) => q.trim().length > QUOTE_MAX)) return { ok: false, msg: `Citation pour l’accueil : ${QUOTE_MAX} caractères au maximum, une ou deux phrases.` };
  const onHome = f.published && f.on_home; // an unpublished talk does not keep a home slot
  if (onHome && !f.quote_fr.trim() && !f.quote_en.trim()) return { ok: false, msg: 'Un talk à l’accueil garde au moins une citation : ajoute-en une.' };
  if (onHome) {
    const others = await all<{ public_name: string | null }>(
      'SELECT public_name FROM talks WHERE on_home = 1 AND NOT (candidate_id = ? AND event_id = ?) ORDER BY id', candidateId, event.id);
    if (others.length >= HOME_MAX) {
      const names = others.map((o) => o.public_name?.trim() || 'sans nom').join(', ');
      return { ok: false, msg: `Déjà ${HOME_MAX} talks sur l’accueil (${names}) : retire-en un de l’accueil depuis sa fiche d’abord.` };
    }
  }
  const t = (v: string) => v.trim() || null;
  const talkId = await insert(
    `INSERT INTO talks (candidate_id, event_id, published, published_at, public_name, title_fr, title_en, tagline_fr, tagline_en, summary_fr, summary_en, testimonial_fr, testimonial_en, quote_fr, quote_en, on_home)
     VALUES (?, ?, ?, CASE WHEN ?::int = 1 THEN ${NOW} END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (candidate_id, event_id) DO UPDATE SET published = excluded.published,
       published_at = COALESCE(talks.published_at, excluded.published_at), public_name = excluded.public_name, title_fr = excluded.title_fr, title_en = excluded.title_en,
       tagline_fr = excluded.tagline_fr, tagline_en = excluded.tagline_en, summary_fr = excluded.summary_fr, summary_en = excluded.summary_en,
       testimonial_fr = excluded.testimonial_fr, testimonial_en = excluded.testimonial_en,
       quote_fr = excluded.quote_fr, quote_en = excluded.quote_en, on_home = excluded.on_home, updated_at = ${NOW}`,
    candidateId, event.id, f.published ? 1 : 0, f.published ? 1 : 0, name || null, t(f.title_fr), t(f.title_en),
    t(f.tagline_fr), t(f.tagline_en), t(f.summary_fr), t(f.summary_en), t(f.testimonial_fr), t(f.testimonial_en), t(f.quote_fr), t(f.quote_en), onHome ? 1 : 0,
  );
  return { ok: true, talkId };
}

type Row = Talk & { status: string; talk_language: string | null; subject_title: string | null; ev_city: string; ev_name: string; ev_title: string | null; ev_date: string | null };

async function loadPublic(locale: Locale, onlyId?: number): Promise<PublicTalk[]> {
  const one = onlyId !== undefined; // an id of 0 is no talk, never « all of them »
  const rows = await all<Row>(
    `SELECT t.*, c.status, c.talk_language, s.title AS subject_title, e.city AS ev_city, e.name AS ev_name, e.title AS ev_title, e.event_date AS ev_date
       FROM talks t JOIN candidates c ON c.id = t.candidate_id JOIN devfest_events e ON e.id = t.event_id
       LEFT JOIN subjects s ON s.candidate_id = t.candidate_id
      WHERE ${PUBLIC_TALK_WHERE}${one ? ' AND t.id = ?' : ''}
      ORDER BY e.event_date DESC NULLS LAST, t.published_at DESC NULLS LAST, t.id DESC`,
    ...(one ? [onlyId] : []),
  );
  const shown = rows.filter((r) => isPublic({ published: r.published, status: r.status, eventExists: true }));
  if (!shown.length) return [];
  const photos = await all<{ id: number; talk_id: number; is_portrait: number }>(
    `SELECT p.id, p.talk_id, p.is_portrait FROM talk_photos p JOIN talks t ON t.id = p.talk_id JOIN candidates c ON c.id = t.candidate_id
      WHERE ${PUBLIC_TALK_WHERE}${one ? ' AND t.id = ?' : ''} ORDER BY p.position, p.id`,
    ...(one ? [onlyId] : []),
  );
  return shown.map((r) => {
    const own = photos.filter((p) => p.talk_id === r.id);
    const gallery = own.filter((p) => !p.is_portrait).map((p) => p.id);
    const name = r.public_name?.trim() || '';
    const talkLang = r.talk_language === 'en' || r.talk_language === 'fr' ? r.talk_language : null;
    const title = talkTitle(r.subject_title, talkLang, r.title_fr, r.title_en, locale);
    return {
      id: r.id, slug: talkSlug(r.id, name), name,
      tagline: pickLang(r.tagline_fr, r.tagline_en, locale),
      title: title.title,
      summary: pickLang(r.summary_fr, r.summary_en, locale),
      testimonial: pickLang(r.testimonial_fr, r.testimonial_en, locale),
      quote: pickLang(r.quote_fr, r.quote_en, locale),
      onHome: r.on_home === 1,
      event: { id: r.event_id, name: eventName({ title: r.ev_title, name: r.ev_name }), date: r.ev_date },
      portraitId: own.find((p) => p.is_portrait)?.id ?? gallery[0] ?? null,
      photoIds: gallery,
      lang: {
        title: title.lang,
        tagline: langOf(r.tagline_fr, r.tagline_en, locale),
        summary: langOf(r.summary_fr, r.summary_en, locale),
        testimonial: langOf(r.testimonial_fr, r.testimonial_en, locale),
        quote: langOf(r.quote_fr, r.quote_en, locale),
      },
    };
  });
}

/** Every public talk, most recent event first. */
export const publicTalks = (locale: Locale) => loadPublic(locale);
export async function publicTalk(id: number, locale: Locale): Promise<PublicTalk | null> {
  return (await loadPublic(locale, id))[0] ?? null;
}
/** The public names of the talks on the home page now, for the coach choosing them. */
export async function onHomeNames(): Promise<string[]> {
  return (await all<{ public_name: string | null }>('SELECT public_name FROM talks WHERE on_home = 1 ORDER BY id')).map((r) => r.public_name?.trim() || 'sans nom');
}
/** The home page's quotes: the public talks the coach put there (HOME_MAX at most), most recent event first. */
export async function homeTestimonials(locale: Locale): Promise<PublicTalk[]> {
  return (await publicTalks(locale)).filter((t) => t.onHome && t.quote).slice(0, HOME_MAX);
}
