// Diagnostic journey service: save a screen, advance, complete (recap, tracks, subject, emails).
import { all, get, getSetting, run, tx } from './db.ts';
import { SCREENS, SELF_CHECKS, TRANSMISSION_CODES, asksTransmission, flowFor, profileColumns, resumeScreen, validateScreen, visibleQuestions, type Answers, type Branch, type FieldErrors, type Locale } from './questions.ts';
import {
  eventLabelFor, createCandidate, deleteAnswers, getAnswers, getCandidate, getFormRefs, getRefs, getSubject, getTracks, setAnswers,
  setStatus, touchCandidate, type Candidate,
} from './data.ts';
import { assembleAbstract } from './abstract.ts';
import { autoChecks } from './review.ts';
import { generateTracks } from './topics.ts';
import { journeysOf, sendCandidateCode } from './access.ts';
import { issueLoginCode, verifyLoginCode } from './login-codes.ts';
import { domainRuleOf } from './email-domains.ts';
import { admission } from './admission.ts';
import { todayIso } from './dates.ts';
import { mailboxKey } from './contact.ts';
import { checkChangeRate, checkCreateEmail } from './ratelimit.ts';
import { checkContact, linkAccount, toE164 } from './vigie.ts';
import { decide, type Changed, type KeptVigie } from './vigie-decision.ts';
import { ownFacts, saveVigieRecheck, saveVigieResult } from './vigie-store.ts';
import { accessUrl, appUrl, candidateConfirmation, candidateStarted, coachNewDiagnostic, deferMail, sendMail } from './mail.ts';

export const BRANCH_LABEL: Record<Branch, string> = {
  A: 'A · Recherche de sujet',
  B: 'B · Domaine de prédilection',
  C: 'C · Sujet précis à décrire',
  D: 'D · Proposition prête',
};

export interface WizardState {
  candidate: { name: string; branch: Branch | null; current: string; completed: boolean; locale: Locale };
  answers: Answers;
  refs: Awaited<ReturnType<typeof getFormRefs>>;
  /** abstract draft for C2 (assembled unless hand-edited) */
  draft: string | null;
}

export async function wizardState(c: Candidate): Promise<WizardState> {
  const answers = await getAnswers(c.id);
  const sub = await getSubject(c.id);
  let draft: string | null = null;
  if (c.branch === 'C') {
    const stored = typeof answers['C-abstract'] === 'string' ? (answers['C-abstract'] as string) : null;
    draft = sub?.abstract_edited && stored ? stored : assembleAbstract(answers, c.locale);
  }
  const refs = await getFormRefs(todayIso(), c);
  const current = resumeScreen(c.branch, c.current_screen, asksTransmission(c.city, refs));
  return {
    candidate: { name: c.name ?? '', branch: c.branch, current, completed: !!c.completed_at, locale: c.locale },
    answers,
    refs,
    draft,
  };
}

export type SubmitResult =
  // `suggestion`/`keepable`: Vigie saw a likely typo in the email domain (« Tu voulais dire …@gmail.com ? »), and whether she may keep hers.
  // `fatal: 'signup_refused'`: Vigie refused the contact details; she is told nothing more.
  | { ok: false; errors: FieldErrors; fatal?: string; closedOn?: string | null; devCode?: string; suggestion?: string; keepable?: boolean }
  | { ok: true; candidateId: number; next: string; created: boolean; completed: boolean };

/**
 * What waits behind a code issued for « Ton profil »: her answers until the code is typed (cleared when it is used or void), and the
 * verdict Vigie gave on them, kept on the dossier once it is written (none when Vigie could not be asked). `vigieFields`: for a change,
 * the fields Vigie re-checked (its names), merged then with what the dossier keeps of the others.
 */
type PendingProfile = {
  answers: Answers; locale: Locale; startNew: boolean; change?: boolean; candidateId?: number; vigie?: KeptVigie; vigieFields?: string[];
};

/**
 * Persist one screen (autosave at every step). `session` = the candidate of her session: without one only the profile screen can be sent,
 * and it creates nothing: a code goes to the address, the dossier exists once she types it (completeProfileWithCode). `keepEmail`: the
 * address she chose to keep after Vigie suggested another domain (« Garder mon adresse »).
 */
export function submitScreen(session: Candidate | undefined, screenId: string, values: Answers, ui: Locale, ip = 'unknown', startNew = false, keepEmail?: string): Promise<SubmitResult> {
  return saveScreen(session, screenId, values, ui, ip, startNew, false, keepEmail);
}

/** The contact fields Vigie judges (its names): what a whole re-check of an existing dossier covers (the `ip` reasons stay). */
const CONTACT_FIELDS = ['email', 'phone', 'display_name'];

/**
 * `afterCode`: the address was proven by the code, so the profile is written (and a dossier created when there is none), with Vigie's
 * verdict given before the code was sent (`fromCode`). Never exported as such.
 */
async function saveScreen(
  session: Candidate | undefined, screenId: string, values: Answers, ui: Locale, ip: string, startNew: boolean, afterCode: boolean,
  keepEmail?: string, fromCode?: { vigie?: KeptVigie; vigieFields?: string[] },
): Promise<SubmitResult> {
  const screen = SCREENS[screenId];
  if (!screen) return { ok: false, errors: {}, fatal: 'unknown_screen' };
  let c = session ? await getCandidate(session.id) : undefined;
  const refs = await getFormRefs(todayIso(), c); // a dossier that exists may keep the event she chose, even one no longer offered
  if (!c && screenId !== 'profile') return { ok: false, errors: {}, fatal: 'no_session' };
  if (c?.completed_at) return { ok: false, errors: {}, fatal: 'already_completed' };
  let gate = await admission(c);
  // closed with her own event, « Ton profil » may still move her to one that is open (a dossier left on a past event must not keep her
  // out of the next one)
  const asked = screenId === 'profile' && typeof values['P2'] === 'string' ? values['P2'] : null;
  if (!gate.open && c && asked && asked !== c.city) gate = await admission({ ...c, city: asked, city_other: null });
  if (!gate.open) return { ok: false, errors: {}, fatal: 'closed', closedOn: gate.closedOn };
  const existing = c ? await getAnswers(c.id) : {};
  const merged: Answers = { ...existing, ...values };

  // The pivot decides which screens are legal; others are only reachable once it is set.
  const branch: Branch | null = (screenId === 'diag2' ? (values['D6'] as Branch | undefined) : undefined) ?? c?.branch ?? null;
  // the « Transmission » screen belongs to her flow only when the event she chose (on this very screen, or before) asks for it
  const transmission = asksTransmission(merged['P2'] ?? c?.city, refs);
  // no screen after diag2 before the pivot is set: without a branch the transmission screen would be the last one and finish the form
  if (screenId !== 'profile' && screenId !== 'diag1' && screenId !== 'diag2' && (!branch || !flowFor(branch, transmission).includes(screenId))) {
    return { ok: false, errors: {}, fatal: 'wrong_branch' };
  }

  const errors: FieldErrors = validateScreen(screen, merged, refs);
  if (Object.keys(errors).length) return { ok: false, errors };
  const newEmail = screenId === 'profile' ? String(merged['P4'] ?? '').trim() : '';
  const changing = screenId === 'profile' && !!c && mailboxKey(newEmail) !== mailboxKey(c.email ?? '');
  // An admin rule judges only an address that counts (a new dossier, or a changed email): a number or name change on a dossier whose
  // domain was blocked later is not refused for it. A blocked address is a field error like any other, before anything is counted
  // and before Vigie is asked. A matching `allow` goes to `decide`, which lifts Vigie's domain reasons.
  const domainRule = screenId === 'profile' && !afterCode && (!c || changing) ? await domainRuleOf(newEmail) : null;
  if (domainRule === 'block') return { ok: false, errors: { P4: 'disposable_email' } };

  // Contact details that are new (a new dossier) or changed (email, number or name) are judged by Vigie before anything is sent or
  // written. A change is counted first, whatever changes: a session must not spend the Vigie key's allowance at API speed. The
  // mailbox allowance comes after Vigie, so a refused address does not use up the allowance of the mailbox it names. Vigie
  // unreachable never blocks her: the dossier is then simply unverified.
  let vigie: KeptVigie | null = afterCode ? (fromCode?.vigie ?? null) : null;
  // for an existing dossier, the fields re-checked: the stored reasons of the others are kept (none known: a whole re-check)
  let vigieFields: string[] | null = afterCode ? (fromCode?.vigieFields ?? null) : null;
  if (screenId === 'profile' && !afterCode) {
    const name = String(merged['P1'] ?? '');
    const e164 = toE164(String(merged['P3'] ?? ''));
    if (!e164) return { ok: false, errors: { P3: 'invalid_phone' } };
    const changed: Changed = c
      ? { isNew: false, email: changing, phone: e164 !== toE164(c.whatsapp ?? ''), name: name.trim() !== (c.name ?? '').trim() }
      : { isNew: true, email: true, phone: true, name: true };
    if (changed.isNew || changed.email || changed.phone || changed.name) {
      if (c && !(await checkChangeRate(ip, c.id)).ok) return { ok: false, errors: {}, fatal: 'rate_limited' };
      const own = await ownFacts(newEmail, e164, c?.id);
      const check = await checkContact({ email: newEmail, phone: e164, ip, name, accountRef: c?.id });
      const d = decide({ check, changed, domainRule, own, email: newEmail, keepEmail });
      if (d.kind === 'field') {
        return { ok: false, errors: d.errors, ...(d.suggestion ? { suggestion: d.suggestion } : {}), ...(d.keepable !== undefined ? { keepable: d.keepable } : {}) };
      }
      if (d.kind === 'refuse') return { ok: false, errors: {}, fatal: 'signup_refused' };
      vigie = d.vigie;
      if (c) vigieFields = [changed.email && 'email', changed.phone && 'phone', changed.name && 'display_name'].filter((f): f is string => !!f);
    }
  }

  // « Ton profil » is where an address is proven. Without a session nothing is created: the answers wait with a code sent to the
  // address (the same answer for every address, known or not, so it tells a stranger nothing). A session that changes its email does
  // the same for the new address, and keeps the old one until the code is typed. The checks come first, counted only now that the
  // form is valid (a typo elsewhere on the screen must not use up the allowance) and before anything is sent. Saving the same
  // mailbox again (Back, then Next) costs nothing. A change was already counted by its own ceilings above.
  if (screenId === 'profile' && !afterCode && newEmail && (!c || changing)) {
    if (!(await checkCreateEmail(newEmail)).ok) return { ok: false, errors: {}, fatal: 'email_rate_limited' };
    // only what the profile screen asks, as saved later: whatever else a client sent never reaches the table
    const kept: Answers = {};
    for (const q of visibleQuestions(screen, merged)) if (merged[q.code] !== undefined) kept[q.code] = merged[q.code];
    const pending: PendingProfile = { answers: kept, locale: ui, startNew, ...(c ? { change: true, candidateId: c.id } : {}), ...(vigie ? { vigie, ...(c && vigieFields ? { vigieFields } : {}) } : {}) };
    const code = await issueLoginCode({ purpose: 'candidate', email: newEmail, payload: pending });
    await sendCandidateCode(newEmail, ui, code);
    // `devCode` only under `next dev` (same rule as /api/acces): a developer without a mail provider, and the browser check, can type it
    return { ok: false, errors: {}, fatal: 'code_needed', ...(process.env.NODE_ENV === 'development' ? { devCode: code } : {}) };
  }
  if (!c && !afterCode) return { ok: false, errors: {}, fatal: 'no_session' }; // defensive: a dossier is only ever created once the code is typed

  const result = await tx(async () => {
    let created = false;
    if (!c) {
      c = await createCandidate(ui);
      created = true;
    }
    const cur = c;
    const id = cur.id;
    const toSave: Answers = {};
    for (const q of visibleQuestions(screen, merged)) if (merged[q.code] !== undefined) toSave[q.code] = merged[q.code];
    // drop answers of questions hidden by a conditional
    await deleteAnswers(id, screen.questions.filter((q) => q.showIf && !q.showIf(merged)).map((q) => q.code));

    if (screen.kind === 'draft') {
      const text = String(values['C-abstract'] ?? '');
      const assembled = assembleAbstract(merged, cur.locale);
      toSave['C-abstract'] = text;
      await run(
        `INSERT INTO subjects (candidate_id, abstract_edited) VALUES (?,?)
         ON CONFLICT(candidate_id) DO UPDATE SET abstract_edited=excluded.abstract_edited`,
        id, text.trim() === assembled.trim() ? 0 : 1,
      );
    }
    if (screen.kind === 'review') {
      for (const s of SELF_CHECKS) toSave[`chk_${s.code}`] = values[`chk_${s.code}`] ? '1' : '0';
      const title = String(merged['D1-a'] ?? '');
      const abstract = String(merged['D1-b'] ?? '');
      for (const r of autoChecks(title, abstract)) {
        const value = r.words !== undefined ? String(r.words) : (r.keyword ?? '');
        await run(
          `INSERT INTO review_items (candidate_id,criterion,result,value) VALUES (?,?,?,?)
           ON CONFLICT(candidate_id,criterion) DO UPDATE SET result=excluded.result, value=excluded.value`,
          id, r.code, r.ok ? 'ok' : 'a_revoir', value,
        );
      }
      for (const s of SELF_CHECKS) {
        await run(
          `INSERT INTO review_items (candidate_id,criterion,result,value) VALUES (?,?,?,NULL)
           ON CONFLICT(candidate_id,criterion) DO UPDATE SET result=excluded.result`,
          id, s.code, values[`chk_${s.code}`] ? 'coche' : 'non_coche',
        );
      }
    }
    await setAnswers(id, toSave);

    if (screenId === 'profile') {
      const p = profileColumns({ ...existing, ...toSave });
      // she moved to an event that does not ask the transmission questions: her answers to them go (a coach turning the switch off keeps them)
      if (cur.city && p.city !== cur.city && !transmission) await deleteAnswers(id, [...TRANSMISSION_CODES]);
      await run(
        `UPDATE candidates SET name=?, city=?, city_other=?, whatsapp=?, email=?, role=?, seniority=? WHERE id=?`,
        p.name, p.city, p.city_other, p.whatsapp, p.email, p.role, p.seniority, id,
      );
      if (afterCode) await run(`UPDATE candidates SET email_verified_at=(now() at time zone 'utc') WHERE id=?`, id); // the code proved this address
      // Vigie's verdict goes with the profile it judged, in this transaction: a new dossier keeps it whole; an existing one merges it
      // with what it keeps of the fields not re-checked (a signed-out re-submit landing on her open dossier re-checked all three
      // contact fields, so its stored `ip` reasons and a valid clearance stay)
      if (vigie) {
        if (created) await saveVigieResult(id, vigie);
        else await saveVigieRecheck(id, vigie, vigieFields ?? CONTACT_FIELDS);
      }
    }
    let newBranch = cur.branch;
    if (screenId === 'diag2') {
      newBranch = String(merged['D6']) as Branch;
      await run('UPDATE candidates SET branch=?, talk_language=? WHERE id=?', newBranch, String(merged['P5'] ?? ''), id);
    }

    // Advance
    const flow = flowFor(newBranch, transmission);
    const idx = flow.indexOf(screenId);
    const nextId = idx + 1 < flow.length ? flow[idx + 1] : 'done';
    const furthest = flow.indexOf(cur.current_screen);
    const sameBranch = newBranch === cur.branch;
    // Resume pointer = furthest screen reached (editing an earlier screen does not move it backwards).
    // she moved to an event that asks the transmission questions while already past them: she resumes there, never beyond unanswered ones
    const reopened = screenId === 'profile' && transmission && !asksTransmission(cur.city, refs) && furthest > flow.indexOf('transmission');
    const pointer = reopened ? 'transmission' : nextId !== 'done' && sameBranch && furthest > idx + 1 ? cur.current_screen : nextId;
    await touchCandidate(id, true);
    // The last screen finishes the form in this same transaction: the « done » marker, the end date, the status and the subject row go
    // together or not at all (a failure leaves her on the last screen, never « done » without a date). The mails go out after the commit.
    if (nextId === 'done') return { id, created, nextId, finishedNow: (await finalizeCandidate(id)) === 'notify' };
    await run('UPDATE candidates SET current_screen=? WHERE id=?', pointer, id);
    return { id, created, nextId, finishedNow: false };
  });

  // the link to Vigie's account only once the dossier is committed; it never fails the save
  if (vigie) await linkAccount(vigie.checkId, result.id);
  const fresh = (await getCandidate(result.id))!;
  if (result.created && fresh.email) {
    const m = candidateStarted({ name: fresh.name ?? '' }, accessUrl(), fresh.locale);
    deferMail(() => sendMail({ ...m, to: fresh.email!, kind: 'candidate_started', candidateId: fresh.id }));
  }
  if (result.finishedNow) deferMail(() => notifyCompletion(fresh.id)); // after the response: the candidate never waits on email
  return { ok: true, candidateId: result.id, next: result.nextId, created: result.created, completed: result.nextId === 'done' };
}

/**
 * The database part of finishing the form, for a transaction that is already open (or opened by completeDiagnostic): the completion is
 * claimed in one statement (of two simultaneous submissions only one changes the row, so the subject row and the mails are never doubled),
 * then the status and the subject row are written. Returns whether this call finished it. `completedAt` (a UTC timestamp) dates a dossier
 * finished late by the recovery with the moment she sent it, not the moment it was recovered.
 */
export async function finalizeCandidate(id: number, completedAt: string | null = null): Promise<'notify' | 'quiet' | false> {
  const c = (await getCandidate(id))!;
  if (c.completed_at) return false;
  const a = await getAnswers(id);
  const won = await run(`UPDATE candidates SET completed_at=COALESCE(?::timestamp, now() at time zone 'utc'), current_screen='done' WHERE id=? AND completed_at IS NULL`, completedAt, id);
  if (won === 0) return false;
  // A recovery can reach a dossier the team has already dealt with (set aside, say): it is finished, but its status and the mails are left alone.
  const quiet = completedAt !== null && c.status !== 'en_cours';
  if (!quiet) await setStatus(id, 'diagnostic_recu', 'système');
  const fmt = a['D4'] && a['D4'] !== 'ouverte' ? String(a['D4']) : null;
  if (c.branch === 'A' || c.branch === 'B') {
    // no track is made here: the coach gives her orientations first, then generates them (templates or AI) from the fiche
    await run('INSERT INTO subjects (candidate_id,audience,format) VALUES (?,?,?) ON CONFLICT DO NOTHING', id, c.branch === 'B' ? String(a['B3'] ?? '') : null, fmt);
  } else if (c.branch === 'C') {
    await run(
      `INSERT INTO subjects (candidate_id,title,abstract,audience,format) VALUES (?,?,?,?,?)
       ON CONFLICT(candidate_id) DO UPDATE SET title=excluded.title, abstract=excluded.abstract, audience=excluded.audience, format=excluded.format`,
      id, String(a['C1'] ?? ''), String(a['C-abstract'] ?? ''), String(a['C2'] ?? ''), fmt,
    );
  } else if (c.branch === 'D') {
    await run(
      `INSERT INTO subjects (candidate_id,title,abstract,audience,format,application_state) VALUES (?,?,?,?,?,?)
       ON CONFLICT(candidate_id) DO UPDATE SET title=excluded.title, abstract=excluded.abstract, audience=excluded.audience, format=excluded.format, application_state=excluded.application_state`,
      id, String(a['D1-a'] ?? ''), String(a['D1-b'] ?? ''), String(a['D1-c'] ?? ''), fmt, String(a['D1-d'] ?? 'a_soumettre'),
    );
  }
  return quiet ? 'quiet' : 'notify';
}

/** Finish the form of a dossier that is not finished (the recovery): the same steps as the last screen, mails included. */
export async function completeDiagnostic(id: number, completedAt: string | null = null) {
  if ((await tx(() => finalizeCandidate(id, completedAt))) === 'notify') deferMail(() => notifyCompletion(id));
}

/** A dossier whose last screen was recorded (« done » marker) without its end date: left so by the former two-step finish. */
export const isStuck = (c: Pick<Candidate, 'current_screen' | 'completed_at'>) => c.current_screen === 'done' && !c.completed_at;

/**
 * Finish a stuck dossier when someone opens it, before answering, so she lands on the confirmation and not on screen 1. The end date is
 * the moment she sent the last page (her last activity), so the closing date does not apply to her: she sent it in time.
 */
export async function healStuck(c: Candidate): Promise<Candidate> {
  if (!isStuck(c)) return c;
  try {
    await completeDiagnostic(c.id, c.last_activity_at);
  } catch (e) {
    // opening her link must not fail because the recovery did (a slow database is what stuck the dossier): the next opening tries again
    console.error('[heal] could not finish dossier', c.id, e);
    return c;
  }
  return (await getCandidate(c.id)) ?? c;
}

/**
 * Who the team emails about a candidate go to: her coach when that person is still active and still holds the coach role; otherwise
 * (unassigned, deactivated, role lost) every active admin. The notification address of the settings gets them in both cases.
 */
export async function coachRecipients(c: Candidate): Promise<{ name: string; email: string }[]> {
  const out = new Map<string, string>();
  const coach = c.coach_id
    ? await get<{ name: string; email: string }>(
      `SELECT c.name, c.email FROM coaches c
       WHERE c.id=? AND c.active=1 AND EXISTS (SELECT 1 FROM team_roles r WHERE r.coach_id=c.id AND r.role='coach')`,
      c.coach_id)
    : undefined;
  const people = coach
    ? [coach]
    : await all<{ name: string; email: string }>(
      `SELECT c.name, c.email FROM coaches c
       WHERE c.active=1 AND EXISTS (SELECT 1 FROM team_roles r WHERE r.coach_id=c.id AND r.role='admin') ORDER BY c.id`);
  for (const p of people) out.set(p.email.toLowerCase(), p.name);
  const extra = (await getSetting('notification_email')).trim();
  for (const e of extra.split(/[,;\s]+/).filter(Boolean)) if (!out.has(e.toLowerCase())) out.set(e.toLowerCase(), 'SheSpeaks');
  return [...out].map(([email, name]) => ({ name, email }));
}

async function notifyCompletion(id: number) {
  const c = (await getCandidate(id))!;
  const a = await getAnswers(id);
  const sub = await getSubject(id);
  const jobs: Promise<unknown>[] = [];
  // candidate: confirmation of reception
  if (c.email) {
    const m = candidateConfirmation({ name: c.name ?? '' }, accessUrl(), c.locale);
    jobs.push(sendMail({ ...m, to: c.email, kind: 'candidate_confirmation', candidateId: id }));
  }
  // coach(es) / admin: new diagnostic, with direct link to the fiche
  const m = coachNewDiagnostic(
    {
      name: c.name ?? '', eventLabel: await eventLabelFor(c), branchLabel: c.branch ? BRANCH_LABEL[c.branch] : '—',
      whatsapp: c.whatsapp ?? '', email: c.email, subject: sub?.title || String(a['C1'] ?? a['D1-a'] ?? '') || null,
    },
    `${appUrl()}/admin/candidates/${id}`,
  );
  for (const r of await coachRecipients(c)) jobs.push(sendMail({ ...m, to: r.email, kind: 'coach_new_diagnostic', candidateId: id }));
  await Promise.allSettled(jobs); // sendMail never throws; Resend sends are serialised by the queue in mail.ts
}

/**
 * Regenerate the template proposals (coach action). Only the proposals nobody has acted on are replaced: the coach's own tracks,
 * the chosen one, the shortlisted ones and the ones she set aside all stay (a set-aside title is not proposed again).
 * Suggestions made by the AI are not touched here.
 */
export async function regenerateTracks(id: number) {
  const c = await getCandidate(id);
  if (!c || (c.branch !== 'A' && c.branch !== 'B')) return;
  const a = await getAnswers(id);
  await run(`DELETE FROM tracks WHERE candidate_id=? AND state='generee' AND origin IN ('personnelle','croisement')`, id);
  const kept = await getTracks(id);
  const have = new Set(kept.map((t) => t.title.toLowerCase()));
  const inPlay = kept.filter((t) => (t.origin === 'personnelle' || t.origin === 'croisement') && t.state !== 'ecartee').length;
  // ask for more than five: the ones the coach already handled are filtered out, and the rest must still make five in play
  const gen = generateTracks(a, c.branch, c.locale, await getRefs(), 2026, 5 + kept.length).filter((t) => !have.has(t.title.toLowerCase()));
  const base = kept.reduce((max, t) => Math.max(max, t.position + 1), 0);
  let i = 0;
  for (const t of gen.slice(0, Math.max(0, 5 - inPlay))) {
    await run('INSERT INTO tracks (candidate_id,title,angle,format,domain,hook,origin,position) VALUES (?,?,?,?,?,?,?,?)', id, t.title, t.angle, t.format, t.domain, t.hook ?? null, t.origin, base + i++);
  }
}

export type ProfileCodeResult =
  | { ok: true; candidateId: number; next: string; change?: boolean }
  | { wrong: true }
  | { retryAfterSec: number }
  | { choose: true }
  | { failed: true; fatal: string };

const asPending = (p: unknown): PendingProfile | null => {
  const x = p as Partial<PendingProfile> | null;
  return x && typeof x === 'object' && x.answers && typeof x.answers === 'object' ? (x as PendingProfile) : null;
};
/** The code carries a change of email for an existing dossier (it is typed on « Ton profil », in the session that asked for it). */
export const isPendingChange = (p: unknown): boolean => !!asPending(p)?.change;

/**
 * The code typed after « Ton profil »: it applies the answers that waited for it. A change of email updates that dossier, and only from
 * the session of that dossier (`sessionCandidateId`): anyone else holding the code gets `{ wrong: true }` and the code stays unspent. An
 * address without dossier gets one; an unfinished dossier is opened and updated; an address with only finished dossiers gets
 * `{ choose: true }` (the code stays usable for that choice: open her space with it, or start a new one with `startNew`). The caller
 * opens the session.
 */
export async function completeProfileWithCode(email: string, code: string, ip: string, startNew: boolean, sessionCandidateId?: number): Promise<ProfileCodeResult> {
  const to = email.trim().slice(0, 254);
  const foreignChange = (pending: PendingProfile | null): boolean => !!pending?.change && (!pending.candidateId || pending.candidateId !== sessionCandidateId);
  // a code that carries no profile (one sent for signing in) is not for this door: left unspent, and so is a change asked by another session
  const needsChoice = async (payload: unknown): Promise<boolean> => {
    const pending = asPending(payload);
    if (!pending || foreignChange(pending)) return true;
    if (pending.change || startNew || pending.startNew) return false;
    const rows = await journeysOf(to);
    return rows.length > 0 && rows.every((r) => !!r.completed_at);
  };
  // verifyLoginCode asks `keep` only while tries remain: when it was not asked, the code is spent (its 5th try)
  let asked = false; let kept = false;
  const v = await verifyLoginCode({ purpose: 'candidate', email: to, code, ip, keep: async (p) => { asked = true; kept = await needsChoice(p); return kept; } });
  if (!('ok' in v)) return v;
  const pending = asPending(v.payload);
  if (!pending || foreignChange(pending)) return { wrong: true };
  if (await needsChoice(pending)) {
    if (asked && kept) return { choose: true };
    // the code was spent by its last try: a choice could not use it, so she gets her most recent dossier, as /acces would give it
    const rows = await journeysOf(to);
    const last = rows[0];
    if (!last) return { wrong: true };
    await run(`UPDATE candidates SET email_verified_at=(now() at time zone 'utc') WHERE id=? AND email_verified_at IS NULL`, last.id);
    return { ok: true, candidateId: last.id, next: 'done' };
  }
  return applyPendingProfile(to, pending, ip);
}

/** The proven answers of a pending profile, written: to the dossier whose email changes, to her unfinished dossier, or to a new one. */
async function applyPendingProfile(to: string, pending: PendingProfile, ip: string): Promise<ProfileCodeResult> {
  let target: Candidate | undefined;
  if (pending.change) {
    target = pending.candidateId ? await getCandidate(pending.candidateId) : undefined;
    if (!target || target.completed_at) return { failed: true, fatal: 'already_completed' };
  } else {
    const rows = await journeysOf(to);
    const open = rows.find((r) => !r.completed_at);
    target = open ? await getCandidate(open.id) : undefined; // no dossier, or only finished ones and she asked for a new one: created below
  }
  // Vigie's verdict on these answers, given before the code was sent, is written with them and linked after the commit (saveScreen)
  const res = await saveScreen(target, 'profile', pending.answers, pending.locale, ip, false, true, undefined,
    { vigie: pending.vigie, vigieFields: pending.change ? pending.vigieFields : undefined });
  if (!res.ok) return { failed: true, fatal: res.fatal ?? 'invalid' };
  return { ok: true, candidateId: res.candidateId, next: res.next, ...(pending.change ? { change: true } : {}) };
}

/**
 * A code typed on /acces (« Retrouver mon espace ») that carries a pending new-dossier profile: she lost the form's code step (a new
 * tab, another browser), and the code is enough. Her answers are applied as the form's code step applies them: her dossier is created,
 * or her unfinished one updated. Returns the dossier, or `null` when there is nothing to apply here: not a new-dossier profile, or an
 * address with only finished dossiers and no new journey asked for (/acces then opens her most recent one, as « Ouvrir mon espace »).
 */
export async function applyPendingFromAccess(email: string, payload: unknown, ip: string): Promise<{ candidateId: number } | null> {
  const pending = asPending(payload);
  if (!pending || pending.change) return null;
  const to = email.trim().slice(0, 254);
  const rows = await journeysOf(to);
  if (!pending.startNew && rows.length > 0 && rows.every((r) => !!r.completed_at)) return null;
  const r = await applyPendingProfile(to, pending, ip);
  return 'ok' in r ? { candidateId: r.candidateId } : null;
}
