// « Retrouver mon espace »: a candidate types her email and receives a one-time code (login-codes.ts), types it back and opens her
// dossier in a session (sessions.ts). The answer never says whether the address is known (same response, the email is sent after it).
import { all, run } from './db.ts';
import { mailboxKey } from './contact.ts';
import { issueLoginCode, verifyLoginCode } from './login-codes.ts';
import { deferMail, loginCodeEmail, runNow, sendMail } from './mail.ts';
import { checkAccessRate } from './ratelimit.ts';
import { getCandidate } from './data.ts';
import { applyPendingFromAccess, isPendingChange } from './diagnostic.ts';
import type { Locale } from './questions.ts';

export type Journey = { id: number; email: string; completed_at: string | null; created_at: string; city: string | null; city_other: string | null; locale: Locale };

/** The journeys of one mailbox (same rules as everywhere: case, dots and +tags of Gmail…), most recent first. */
export async function journeysOf(email: string): Promise<Journey[]> {
  const box = mailboxKey(email.trim().toLowerCase());
  if (!box) return [];
  return (await all<Journey>(
    `SELECT id,email,completed_at,created_at,city,city_other,locale FROM candidates WHERE email IS NOT NULL AND name IS NOT NULL ORDER BY created_at DESC LIMIT 2000`))
    .filter((r) => mailboxKey(r.email) === box);
}
/** The journey a code opens: the one she has not finished, else the most recent. */
export const resumeTarget = (rows: Journey[]): Journey | undefined => rows.find((r) => !r.completed_at) ?? rows[0];

type Sender = (to: string, loc: Locale, code: string) => Promise<void>;
let sender: Sender = async (to, loc, code) => {
  await sendMail({ ...loginCodeEmail(code, loc, 'candidate'), to, kind: 'candidate_code' });
};
/** Tests replace the sender to see what would be sent. */
export const setAccessSender = (s: Sender) => { sender = s; };

/** Sends a code to an address (after the response in a real request). */
export async function sendCandidateCode(to: string, loc: Locale, code: string): Promise<void> {
  if (runNow()) await sender(to, loc, code); else deferMail(() => sender(to, loc, code));
}

/**
 * A code goes to the address when it has a dossier. `devCode` comes back only under `next dev` (never in a production build), so a
 * developer without a mail provider can sign in; the code is also in the server console.
 */
export async function requestAccess(email: string, ip: string): Promise<{ retryAfterSec?: number; devCode?: string }> {
  const e = email.trim().toLowerCase().slice(0, 254);
  const rate = await checkAccessRate(ip, e ? mailboxKey(e) : '');
  if (!rate.ok) return { retryAfterSec: rate.retryAfterSec };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return {};
  let devCode: string | undefined;
  const job = async () => {
    const rows = await journeysOf(e);
    if (!rows.length) return;
    const target = resumeTarget(rows)!;
    const code = await issueLoginCode({ purpose: 'candidate', email: e });
    if (process.env.NODE_ENV === 'development') devCode = code;
    // the address she typed when it is a registered one (same mailbox either way), else the most recent registered one
    const to = rows.find((r) => r.email.trim().toLowerCase() === e)?.email ?? rows[0].email;
    await sender(to, target.locale, code);
  };
  if (runNow()) await job(); else deferMail(job);
  return devCode ? { devCode } : {};
}

export type SignIn =
  | { ok: true; candidateId: number; next: '/plan' | '/interet'; others: number }
  | { wrong: true }
  | { retryAfterSec: number }
  /** the right code, but it confirms a new email: it is typed on « Ton profil », in the session that asked for it (left unspent) */
  | { changeCode: true };

/**
 * The code typed for her email -> the dossier it opens (the unfinished one, else the most recent). An unknown address and a wrong code
 * take the same path and give the same answer. A code sent by « Ton profil » works here too: the answers waiting behind it are applied
 * first (her dossier is created, or her unfinished one updated), because she may have lost the form's tab. A code that confirms a new
 * email is not spent here: only its holder learns that it belongs to « Ton profil ». The caller opens the session.
 */
export async function signInCandidate(email: string, code: string, ip: string): Promise<SignIn> {
  // verifyLoginCode asks `keep` only while tries remain: a change code spent by its last try is simply wrong
  let kept = false;
  const v = await verifyLoginCode({ purpose: 'candidate', email, code, ip, keep: async (p) => (kept = isPendingChange(p)) });
  if (!('ok' in v)) return v;
  if (isPendingChange(v.payload)) return kept ? { changeCode: true } : { wrong: true };
  const applied = await applyPendingFromAccess(email, v.payload, ip);
  const rows = await journeysOf(email);
  const target = applied ? rows.find((r) => r.id === applied.candidateId) : resumeTarget(rows);
  if (!target) return { wrong: true };
  // only the dossier she opens is marked: the proof belongs to the session that typed the code (see mailbox_proven), not to the other rows
  await run(`UPDATE candidates SET email_verified_at=(now() at time zone 'utc') WHERE id=? AND email_verified_at IS NULL`, target.id);
  return { ok: true, candidateId: target.id, next: target.completed_at ? '/plan' : '/interet', others: rows.length - 1 };
}

/** The dossiers of her mailbox, listed only to a session that proved the mailbox with a code (a dossier made through the form proves nothing). */
export async function dossiersOfProven(c: { id: number; email: string | null }, mailboxProven: boolean): Promise<Journey[]> {
  if (!mailboxProven || !c.email) return [];
  const rows = await journeysOf(c.email);
  return rows.some((r) => r.id === c.id) ? rows : [];
}

/** True only when both dossiers belong to the same mailbox and the session proved it (it may then move without a new code). */
export async function switchDossier(currentCandidateId: number, targetId: number, mailboxProven: boolean): Promise<boolean> {
  if (!Number.isInteger(currentCandidateId) || !Number.isInteger(targetId)) return false;
  const cur = await getCandidate(currentCandidateId);
  if (!cur) return false;
  if (!(await dossiersOfProven(cur, mailboxProven)).some((r) => r.id === targetId)) return false;
  await run(`UPDATE candidates SET email_verified_at=(now() at time zone 'utc') WHERE id=? AND email_verified_at IS NULL`, targetId);
  return true;
}
