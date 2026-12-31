// Data access for candidates, answers, tracks, subjects, events, refs.
import { all, get, getSetting, insert, run, tx } from './db.ts';
import { revokeCandidateSessions } from './sessions.ts';
import { domainRuleOf } from './email-domains.ts';
import { checkContact, linkAccount, toE164 } from './vigie.ts';
import { decide, reasonLabel } from './vigie-decision.ts';
import { ownFacts, saveVigieRecheck } from './vigie-store.ts';
import { DICT } from './i18n.ts';
import { DEFAULT_ANGLES, DEFAULT_DOMAINS, OTHER_EVENT, isEmail, type Answers, type Answer, type Option, type Refs, type Locale, type Branch } from './questions.ts';
import { norm } from './text.ts';
import { openEvents } from './calendar.ts';
import { todayIso } from './dates.ts';
import type { DevfestEvent } from './roadmap.ts';

export interface Candidate {
  id: number;
  name: string | null;
  city: string | null;
  city_other: string | null;
  whatsapp: string | null;
  email_verified_at: string | null;
  email: string | null;
  locale: Locale;
  talk_language: string | null;
  role: string | null;
  seniority: string | null;
  branch: Branch | null;
  status: string;
  coach_id: number | null;
  current_screen: string;
  consent_photo: number;
  selected_photo_id: number | null;
  next_point_date: string | null;
  completed_at: string | null;
  reminders_sent: number;
  last_reminder_at: string | null;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
  ai_brief?: string | null; // a coach's notes for the AI suggestions (« Précisions pour l'IA »)
  photo_validated_at?: string | null;
  submitted_at?: string | null;
  reopened_at?: string | null; // « Rouvrir les échanges »: only her confirmation counts as submitted again
  admitted_late_at?: string | null; // admitted by the team after the last day to send an interest: her form stays open
  emails_off_at?: string | null; // she refuses the reminders and the news; read it through emails-off.ts, which follows her mailbox
  vigie_check_id?: string | null; // Vigie's accepted check (never a block)
  vigie_verdict?: 'allow' | 'review' | null;
  vigie_reasons?: { code: string; field: string }[] | null;
  vigie_checked_at?: string | null;
  vigie_cleared_at?: string | null; // a coach looked at the review
  vigie_cleared_by?: number | null;
}
export interface Track {
  id: number;
  candidate_id: number;
  title: string;
  angle: string | null;
  format: string | null;
  domain: string | null;
  hook: string | null;
  origin: string;
  state: string;
  position: number;
  provider?: string | null; // claude | openai (origin 'ia')
  model?: string | null; // the AI model that wrote it (origin 'ia')
  pitch?: string | null; // « pourquoi ce sujet lui irait », for the candidate
}
export interface Subject {
  candidate_id: number;
  title: string | null;
  abstract: string | null;
  audience: string | null;
  format: string | null;
  application_state: string;
  abstract_edited: number;
  why?: string | null; // « Pourquoi ces changements »
  plan?: string | null; // « Comment t'y prendre », one step per line
}
export interface Photo {
  id: number;
  candidate_id: number;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: string;
}
export interface Coach {
  id: number;
  name: string;
  whatsapp: string | null;
  email: string;
  active: number;
  created_at: string;
}

// ---- referentials ------------------------------------------------------------
function parseRef(raw: string, fallback: Option[]): Option[] {
  const out: Option[] = [];
  for (const line of raw.split('\n')) {
    const [value, fr, en] = line.split('|').map((s) => s?.trim());
    if (value && fr) out.push({ value, label: { fr, en: en || fr } });
  }
  return out.length ? out : fallback;
}
export const refsToText = (o: Option[]) => o.map((x) => `${x.value} | ${x.label.fr} | ${x.label.en}`).join('\n');
export async function getRefs(): Promise<Refs> {
  const domains = parseRef(await getSetting('domains'), DEFAULT_DOMAINS);
  // Angle ids are fixed (tied to title templates): keep only known ids, fill missing from defaults.
  const custom = parseRef(await getSetting('angles'), DEFAULT_ANGLES);
  const angles = DEFAULT_ANGLES.map((d) => custom.find((c) => c.value === d.value) ?? d);
  // Events come from the admin calendar (value = event slug). Past events stay selectable until a coach removes them.
  const rows = await listEvents();
  const events: Option[] = rows.map((e) => ({ value: e.city, label: { fr: eventName(e), en: eventName(e) } }));
  const transmission = rows.filter((e) => e.ask_transmission === 1).map((e) => e.city);
  return { domains, angles, events: [...events, OTHER_EVENT], transmission };
}

/**
 * What the form offers a new candidate: only the events that are still ahead and after the common rehearsal day, never « Autre ».
 * getRefs() stays the full list, to name the event of a dossier that already exists.
 */
export async function getFormRefs(today = todayIso(), own?: Pick<Candidate, 'city'> | null): Promise<Refs> {
  const refs = await getRefs();
  const open = openEvents(await listEvents(), today, await getSetting('rehearsal_date')).map((e) => e.city);
  // a dossier that exists keeps the event she chose, even one that is no longer offered to new candidates (or « Autre »)
  const keep = own?.city ?? null;
  return { ...refs, events: refs.events.filter((o) => open.includes(o.value) || (keep !== null && o.value === keep)) };
}

// ---- candidates --------------------------------------------------------------
export const getCandidate = (id: number) => get<Candidate>('SELECT * FROM candidates WHERE id=?', id);

export async function createCandidate(locale: Locale): Promise<Candidate> {
  const id = await insert('INSERT INTO candidates (locale) VALUES (?)', locale);
  return (await getCandidate(id))!;
}

export async function getAnswers(id: number): Promise<Answers> {
  const rows = await all<{ code: string; value: string }>('SELECT code,value FROM answers WHERE candidate_id=?', id);
  const out: Answers = {};
  for (const r of rows) out[r.code] = JSON.parse(r.value) as Answer;
  return out;
}
export async function setAnswers(id: number, a: Answers) {
  const up = 'INSERT INTO answers (candidate_id,code,value) VALUES (?,?,?) ON CONFLICT(candidate_id,code) DO UPDATE SET value=excluded.value';
  for (const [code, v] of Object.entries(a)) await run(up, id, code, JSON.stringify(v));
}
export async function deleteAnswers(id: number, codes: string[]) {
  for (const c of codes) await run('DELETE FROM answers WHERE candidate_id=? AND code=?', id, c);
}

export const getTracks = (id: number) => all<Track>('SELECT * FROM tracks WHERE candidate_id=? ORDER BY position, id', id);
export const getSubject = (id: number) => get<Subject>('SELECT * FROM subjects WHERE candidate_id=?', id);
export const getPhotos = (id: number) => all<Photo>('SELECT * FROM photos WHERE candidate_id=? ORDER BY id', id);
export const getCoach = async (id: number | null) => (id ? get<Coach>('SELECT * FROM coaches WHERE id=?', id) : undefined);
export const listCoaches = () => all<Coach & { load: number }>(
  `SELECT c.*, (SELECT COUNT(*)::int FROM candidates x WHERE x.coach_id=c.id) AS load FROM coaches c ORDER BY c.active DESC, c.name`,
);

const NOW = `(now() at time zone 'utc')`;
export async function touchCandidate(id: number, resetReminders = false) {
  await run(
    `UPDATE candidates SET updated_at=${NOW}, last_activity_at=${NOW}${resetReminders ? ', reminders_sent=0, last_reminder_at=NULL' : ''} WHERE id=?`,
    id,
  );
}

/** A coach's edit (note, follow-up date): refreshes the list order but is not candidate activity, so reminders and « inactive depuis » stay true. */
export async function markUpdated(id: number) {
  await run(`UPDATE candidates SET updated_at=${NOW} WHERE id=?`, id);
}

/**
 * Takes the next automatic-reminder slot of an unfinished candidate. False when another run took it, or when she finished or was
 * set aside since the list was read: the loop that sends the emails reads its list first and works through it slowly, so without
 * these two conditions a candidate who completes her form in the meantime would still be told to finish it.
 */
export async function claimReminder(id: number, sent: number): Promise<boolean> {
  const n = await run(
    `UPDATE candidates SET reminders_sent=?, last_reminder_at=${NOW} WHERE id=? AND reminders_sent=? AND status='en_cours' AND completed_at IS NULL`,
    sent + 1, id, sent,
  );
  return n > 0;
}

/**
 * An admin fixes a dossier's address (bounce, typo). Stored as the form stores it (trimmed, lowercase); the new address is not
 * verified, and her sessions end, in one transaction. Only this dossier changes: several may share an email.
 */
export async function changeCandidateEmail(candidateId: number, email: string): Promise<{ ok: true; changed: boolean } | { ok: false; msg: string }> {
  const e = email.trim().toLowerCase();
  if (!isEmail(e)) return { ok: false, msg: "Cette adresse email n'est pas valide." };
  const c = await getCandidate(candidateId);
  if (!c) return { ok: false, msg: 'Candidate introuvable.' };
  if ((c.email ?? '').trim().toLowerCase() === e) return { ok: true, changed: false };
  // an admin block rule refuses the address before Vigie is asked (an `allow` lifts Vigie's domain reasons, in decide)
  const domainRule = await domainRuleOf(e);
  if (domainRule === 'block') return { ok: false, msg: DICT.fr.wiz.errors.disposable_email };
  // Vigie judges the new address only (no IP: the admin's says nothing about her; her old number and name are not re-judged). A typo
  // alone is accepted as a review reason: the admin typed this address on purpose.
  const check = await checkContact({ email: e, phone: toE164(c.whatsapp ?? '') ?? undefined, name: c.name ?? undefined, accountRef: candidateId });
  const own = await ownFacts(e, toE164(c.whatsapp ?? '') ?? '', candidateId);
  const d = decide({ check, changed: { isNew: false, email: true, phone: false, name: false }, domainRule, own, email: e, keepEmail: e });
  if (d.kind === 'field' || d.kind === 'refuse') {
    const codes = d.kind === 'refuse' ? d.reasons.map((r) => r.code) : [d.errors.P4 === 'undeliverable_email' ? 'email_domain_no_mail' : 'email_invalid_syntax'];
    return { ok: false, msg: 'Adresse refusée : ' + codes.map(reasonLabel).join(', ') };
  }
  await tx(async () => {
    await run('UPDATE candidates SET email=?, email_verified_at=NULL WHERE id=?', e, candidateId);
    await setAnswers(candidateId, { P4: e }); // the form prefills from the answer, and a later profile save rewrites the column from it
    await revokeCandidateSessions(candidateId);
    if (d.vigie) await saveVigieRecheck(candidateId, d.vigie, ['email']); // her number's and name's reasons stay
  });
  if (d.vigie) await linkAccount(d.vigie.checkId, candidateId);
  return { ok: true, changed: true };
}

export async function setStatus(id: number, newStatus: string, author: string) {
  const c = await getCandidate(id);
  if (!c || c.status === newStatus) return;
  await run(`UPDATE candidates SET status=?, updated_at=${NOW} WHERE id=?`, newStatus, id);
  await run('INSERT INTO status_history (candidate_id,old_status,new_status,author) VALUES (?,?,?,?)', id, c.status, newStatus, author);
}

// ---- events / calendar -------------------------------------------------------
export type EventRow = DevfestEvent & { id: number };
export const listEvents = () => all<EventRow>('SELECT * FROM devfest_events ORDER BY event_date IS NULL, event_date, name');
/** A comma-separated list column (accepted_formats, themes) as ids; empty means « not stated ». */
export const csvList = (s: string | null | undefined): string[] => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
/** Public name of an event: "DevFest Douala 2026" (falls back to the place name). */
export const eventName = (e: { title?: string | null; name: string }) => e.title?.trim() || e.name;

/** The event a candidate aims at among `events`: by slug, or by the name she typed on « Autre » (the match the coach space uses). */
export function findEvent<E extends { city: string; name: string; title?: string | null }>(c: Pick<Candidate, 'city' | 'city_other'>, events: E[]): E | null {
  const key = c.city === 'autre' ? norm(c.city_other ?? '') : (c.city ?? '');
  if (!key) return null;
  return events.find((e) => e.city === key || norm(e.name) === key || norm(eventName(e)) === key) ?? null;
}
export async function eventFor(c: Pick<Candidate, 'city' | 'city_other'>): Promise<DevfestEvent | null> {
  return findEvent(c, await listEvents());
}

/** Name of the event a candidate chose; "other" events show what she typed. */
export function eventLabel(c: Pick<Candidate, 'city' | 'city_other'>, events: EventRow[], locale: Locale = 'fr'): string {
  if (c.city === 'autre') return c.city_other || OTHER_EVENT.label[locale];
  const e = events.find((x) => x.city === c.city);
  return e ? eventName(e) : c.city || '—';
}
export async function eventLabelFor(c: Pick<Candidate, 'city' | 'city_other'>, locale: Locale = 'fr'): Promise<string> {
  return eventLabel(c, await listEvents(), locale);
}

