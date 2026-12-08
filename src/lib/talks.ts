// Talks shown on the public site: the programme's figures, the « Sur le site » block of a fiche, and the public lists. Who may be shown is
// decided by isPublic (src/lib/proof.ts); PUBLIC_TALK_WHERE is the same rule in SQL, shared with the public photo route.
import { all, get, insert } from './db.ts';
import { findEvent, getCandidate, listEvents, eventName, type Candidate, type EventRow, type Subject } from './data.ts';
import { isPublic, pickLang, programFigures, talkSlug, type FigureRow, type Figures } from './proof.ts';
import type { Locale } from './questions.ts';

const NOW = `(now() at time zone 'utc')`;

export interface Talk {
  id: number;
  candidate_id: number;
  event_id: number;
  published: number;
  published_at: string | Date | null;
  public_name: string | null;
  tagline_fr: string | null; tagline_en: string | null;
  summary_fr: string | null; summary_en: string | null;
  testimonial_fr: string | null; testimonial_en: string | null;
}
export type TalkFields = {
  published: boolean; public_name: string;
  tagline_fr: string; tagline_en: string; summary_fr: string; summary_en: string; testimonial_fr: string; testimonial_en: string;
};
export type PublicTalk = {
  id: number; slug: string; name: string; tagline: string | null; title: string; summary: string | null; testimonial: string | null;
  event: { id: number; name: string; date: string | null }; portraitId: number | null; photoIds: number[];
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
export const NO_EVENT = 'Son événement n’est pas dans le calendrier : ajoute-le dans Événements pour pouvoir publier son talk.';

/** The talk of a fiche for its event, or why « Sur le site » is closed. */
export async function talkForFiche(candidateId: number): Promise<{ talk: Talk | null; event: EventRow | null; candidate: Candidate | null; refusal: string | null }> {
  const candidate = (await getCandidate(candidateId)) ?? null;
  if (!candidate) return { talk: null, event: null, candidate, refusal: 'Fiche introuvable.' };
  const events = await listEvents();
  // a talk already saved keeps its event, even when the event was renamed since (her « Autre » text no longer matches): the coach must
  // always be able to reach it, if only to unpublish it
  const saved = (await get<Talk>('SELECT * FROM talks WHERE candidate_id = ? ORDER BY id LIMIT 1', candidateId)) ?? null;
  const event = (saved && events.find((e) => e.id === saved.event_id)) || findEvent(candidate, events);
  if (candidate.status !== 'jour_j') return { talk: null, event, candidate, refusal: NOT_ON_STAGE };
  if (!event) return { talk: null, event: null, candidate, refusal: NO_EVENT };
  const talk = saved && saved.event_id === event.id ? saved : null;
  return { talk, event, candidate, refusal: null };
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
  const t = (v: string) => v.trim() || null;
  const talkId = await insert(
    `INSERT INTO talks (candidate_id, event_id, published, published_at, public_name, tagline_fr, tagline_en, summary_fr, summary_en, testimonial_fr, testimonial_en)
     VALUES (?, ?, ?, CASE WHEN ?::int = 1 THEN ${NOW} END, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (candidate_id, event_id) DO UPDATE SET published = excluded.published,
       published_at = COALESCE(talks.published_at, excluded.published_at), public_name = excluded.public_name,
       tagline_fr = excluded.tagline_fr, tagline_en = excluded.tagline_en, summary_fr = excluded.summary_fr, summary_en = excluded.summary_en,
       testimonial_fr = excluded.testimonial_fr, testimonial_en = excluded.testimonial_en, updated_at = ${NOW}`,
    candidateId, event.id, f.published ? 1 : 0, f.published ? 1 : 0, name || null,
    t(f.tagline_fr), t(f.tagline_en), t(f.summary_fr), t(f.summary_en), t(f.testimonial_fr), t(f.testimonial_en),
  );
  return { ok: true, talkId };
}

type Row = Talk & { status: string; subject_title: string | null; ev_city: string; ev_name: string; ev_title: string | null; ev_date: string | null };

async function loadPublic(locale: Locale, onlyId?: number): Promise<PublicTalk[]> {
  const rows = await all<Row>(
    `SELECT t.*, c.status, s.title AS subject_title, e.city AS ev_city, e.name AS ev_name, e.title AS ev_title, e.event_date AS ev_date
       FROM talks t JOIN candidates c ON c.id = t.candidate_id JOIN devfest_events e ON e.id = t.event_id
       LEFT JOIN subjects s ON s.candidate_id = t.candidate_id
      WHERE ${PUBLIC_TALK_WHERE}${onlyId ? ' AND t.id = ?' : ''}
      ORDER BY e.event_date DESC NULLS LAST, t.published_at DESC NULLS LAST, t.id DESC`,
    ...(onlyId ? [onlyId] : []),
  );
  const shown = rows.filter((r) => isPublic({ published: r.published, status: r.status, eventExists: true }));
  if (!shown.length) return [];
  const photos = await all<{ id: number; talk_id: number; is_portrait: number }>(
    `SELECT p.id, p.talk_id, p.is_portrait FROM talk_photos p JOIN talks t ON t.id = p.talk_id JOIN candidates c ON c.id = t.candidate_id
      WHERE ${PUBLIC_TALK_WHERE}${onlyId ? ' AND t.id = ?' : ''} ORDER BY p.position, p.id`,
    ...(onlyId ? [onlyId] : []),
  );
  return shown.map((r) => {
    const own = photos.filter((p) => p.talk_id === r.id);
    const gallery = own.filter((p) => !p.is_portrait).map((p) => p.id);
    const name = r.public_name?.trim() || '';
    return {
      id: r.id, slug: talkSlug(r.id, name), name,
      tagline: pickLang(r.tagline_fr, r.tagline_en, locale),
      title: r.subject_title?.trim() || '',
      summary: pickLang(r.summary_fr, r.summary_en, locale),
      testimonial: pickLang(r.testimonial_fr, r.testimonial_en, locale),
      event: { id: r.event_id, name: eventName({ title: r.ev_title, name: r.ev_name }), date: r.ev_date },
      portraitId: own.find((p) => p.is_portrait)?.id ?? gallery[0] ?? null,
      photoIds: gallery,
    };
  });
}

/** Every public talk, most recent event first. */
export const publicTalks = (locale: Locale) => loadPublic(locale);
export async function publicTalk(id: number, locale: Locale): Promise<PublicTalk | null> {
  return (await loadPublic(locale, id))[0] ?? null;
}
/** The home page's testimonials: the most recent public talks that have one. */
export async function homeTestimonials(locale: Locale, limit = 3): Promise<PublicTalk[]> {
  return (await publicTalks(locale)).filter((t) => t.testimonial).slice(0, limit);
}
