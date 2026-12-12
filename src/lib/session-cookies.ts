// The only place that reads or writes the session cookies. Thin on purpose: the rules live in sessions.ts.
import { cache } from 'react';
import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { getCandidate, type Candidate } from './data.ts';
import { createSession, readSession, revokeSession } from './sessions.ts';
import { cookieName, cookieOptions, clearedCookieOptions, type CookieKind } from './session-cookie-options.ts';

export const CANDIDATE_COOKIE = cookieName('candidate');
export const COACH_COOKIE = cookieName('coach');
export const sessionCookieOptions = cookieOptions();
const nameOf = cookieName;

// Wrapped in React cache: do not read it back in the same render after open/close, it would still return the earlier answer.
/** The candidate of this request's session cookie and whether that session proved her mailbox with a code (one lookup per request). */
export const getCandidateSessionInfo = cache(async (): Promise<{ candidate: Candidate | undefined; mailboxProven: boolean }> => {
  const s = await readSession((await cookies()).get(CANDIDATE_COOKIE)?.value);
  if (s?.subject !== 'candidate') return { candidate: undefined, mailboxProven: false };
  return { candidate: await getCandidate(s.candidateId), mailboxProven: s.mailboxProven };
});
/** The candidate of this request's session cookie. */
export const getCandidateFromSession = async (): Promise<Candidate | undefined> => (await getCandidateSessionInfo()).candidate;

async function open(which: CookieKind, raw: string) {
  (await cookies()).set(nameOf(which), raw, sessionCookieOptions);
}
async function close(which: CookieKind) {
  const jar = await cookies();
  const current = jar.get(nameOf(which))?.value;
  if (current) await revokeSession(current);
  jar.set(nameOf(which), '', clearedCookieOptions()); // never jar.delete(): it sends no Secure, which a __Host- cookie needs
}

export async function openCandidateSession(candidateId: number, opts: { mailboxProven?: boolean } = {}): Promise<void> {
  const current = (await cookies()).get(CANDIDATE_COOKIE)?.value;
  if (current) await revokeSession(current);
  await open('candidate', await createSession({ subject: 'candidate', candidateId }, opts));
}
export async function openCoachSession(coachId: number): Promise<void> {
  const current = (await cookies()).get(COACH_COOKIE)?.value;
  if (current) await revokeSession(current);
  await open('coach', await createSession({ subject: 'coach', coachId }));
}
export const closeCandidateSession = () => close('candidate');
export const closeCoachSession = () => close('coach');

/** For route handlers that answer with a NextResponse. */
export function setSessionCookie(res: NextResponse, which: CookieKind, raw: string): void {
  res.cookies.set(nameOf(which), raw, sessionCookieOptions);
}
