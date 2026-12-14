// Coach sign-in: an emailed one-time code (login-codes.ts), typed back on the login page, opens a server-side session (sessions.ts).
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { get, insert, run, tx } from './db.ts';
import type { Coach } from './data.ts';
import { appUrl, coachInvite, deferMail, loginCodeEmail, runNow, sendMail } from './mail.ts';
import { issueLoginCode, verifyLoginCode } from './login-codes.ts';
import { checkLoginRate } from './ratelimit.ts';
import { readSession } from './sessions.ts';
import { grantInitialRoles } from './team.ts';
import { COACH_COOKIE } from './session-cookies.ts';

// cache(): the layout and the page of a request share one lookup
export const getSessionCoach = cache(async (): Promise<Coach | null> => {
  const s = await readSession((await cookies()).get(COACH_COOKIE)?.value); // refuses a coach who is no longer active
  if (s?.subject !== 'coach') return null;
  return (await get<Coach>('SELECT * FROM coaches WHERE id=? AND active=1', s.coachId)) ?? null;
});

export async function requireCoach(): Promise<Coach> {
  const c = await getSessionCoach();
  if (!c) redirect('/admin/login');
  return c;
}

/** Who may sign in: an active member who holds at least one role. Anyone else is answered like an unknown address. */
const signInable = (email: string) =>
  get<Coach>('SELECT c.* FROM coaches c WHERE c.email=? AND c.active=1 AND EXISTS (SELECT 1 FROM team_roles r WHERE r.coach_id=c.id)', email);

type Sender = (to: string, code: string) => Promise<void>;
let sender: Sender = async (to, code) => {
  await sendMail({ ...loginCodeEmail(code, 'fr', 'coach'), to, kind: 'coach_code' });
};
/** Tests replace the sender to see what would be sent. */
export const setCoachCodeSender = (s: Sender) => { sender = s; };

/**
 * Rate limited per IP and per email (see ratelimit.ts), counting every request whether or not the email belongs to a coach.
 * Answers the same way for every address (no account enumeration) and does the same work before answering: the lookup, the code and
 * the email all run after the response (inline under tests and `next dev`, which hands the code back as `devCode`).
 * An address that is not an active member with a role gets no code and leaves no trace.
 */
export async function requestLogin(email: string, ip: string): Promise<{ devCode?: string; retryAfterSec?: number }> {
  const e = email.trim().toLowerCase().slice(0, 254);
  const rate = await checkLoginRate(ip, e);
  if (!rate.ok) return { retryAfterSec: rate.retryAfterSec };
  if (!e) return {};
  let devCode: string | undefined;
  const job = async () => {
    // First start: the very first login is allowed for ADMIN_EMAIL when no coach exists yet; that person is admin and coach.
    if (process.env.ADMIN_EMAIL && e === process.env.ADMIN_EMAIL.trim().toLowerCase() && !(await get('SELECT 1 FROM coaches LIMIT 1'))) {
      // one transaction: a person created without her roles could never sign in, and the first start would not come again
      await tx(async () => grantInitialRoles(await insert('INSERT INTO coaches (name,email) VALUES (?,?)', process.env.ADMIN_NAME || 'Coach', e)));
    }
    const coach = await signInable(e);
    if (!coach) return;
    const code = await issueLoginCode({ purpose: 'coach', email: coach.email });
    if (process.env.NODE_ENV === 'development') devCode = code;
    await sender(coach.email, code);
  };
  if (runNow()) await job().catch((err) => console.error('[auth] login code failed', err));
  else deferMail(() => job().catch((err) => console.error('[auth] login code failed', err)));
  return devCode ? { devCode } : {};
}

export type CoachSignIn = { ok: true; coachId: number } | { wrong: true } | { retryAfterSec: number };

/** The code typed for the coach's email. An unknown address, an inactive member, one without a role and a wrong code give the same answer. The caller opens the session. */
export async function signInCoach(email: string, code: string, ip: string): Promise<CoachSignIn> {
  const e = email.trim().toLowerCase().slice(0, 254);
  const v = await verifyLoginCode({ purpose: 'coach', email: e, code, ip });
  if (!('ok' in v)) return v;
  const coach = await signInable(e);
  if (!coach) return { wrong: true };
  await run(`UPDATE coaches SET email_verified_at=(now() at time zone 'utc') WHERE id=? AND email_verified_at IS NULL`, coach.id);
  return { ok: true, coachId: coach.id };
}

/** The invitation tells the coach to sign in with their email: no link, no secret. */
export async function inviteCoach(coach: Coach, invitedBy: string) {
  const m = coachInvite(coach.name, invitedBy, `${appUrl()}/admin/login`);
  return sendMail({ ...m, to: coach.email, kind: 'coach_invite' });
}
