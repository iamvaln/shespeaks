// The only place that reads or writes the session cookies. Thin on purpose: the rules live in sessions.ts.
import { cache } from 'react';
import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { getCandidate, type Candidate } from './data.ts';
import { createSession, readSession, revokeSession, SESSION_MAX_DAYS } from './sessions.ts';

// __Host- (production) needs Secure, path=/ and no domain, which the options below always give.
const PREFIX = process.env.NODE_ENV === 'production' ? '__Host-' : '';
export const CANDIDATE_COOKIE = `${PREFIX}ss_session`;
export const COACH_COOKIE = `${PREFIX}ss_coach`;
const nameOf = (which: 'candidate' | 'coach') => (which === 'candidate' ? CANDIDATE_COOKIE : COACH_COOKIE);

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: SESSION_MAX_DAYS * 86400,
};

/** The candidate of this request's session cookie (one lookup per request). */
export const getCandidateFromSession = cache(async (): Promise<Candidate | undefined> => {
  const s = await readSession((await cookies()).get(CANDIDATE_COOKIE)?.value);
  return s?.subject === 'candidate' ? getCandidate(s.candidateId) : undefined;
});

async function open(which: 'candidate' | 'coach', raw: string) {
  (await cookies()).set(nameOf(which), raw, sessionCookieOptions);
}
async function close(which: 'candidate' | 'coach') {
  const jar = await cookies();
  const current = jar.get(nameOf(which))?.value;
  if (current) await revokeSession(current);
  jar.delete(nameOf(which));
}

export async function openCandidateSession(candidateId: number): Promise<void> {
  const current = (await cookies()).get(CANDIDATE_COOKIE)?.value;
  if (current) await revokeSession(current);
  await open('candidate', await createSession({ subject: 'candidate', candidateId }));
}
export async function openCoachSession(coachId: number): Promise<void> {
  const current = (await cookies()).get(COACH_COOKIE)?.value;
  if (current) await revokeSession(current);
  await open('coach', await createSession({ subject: 'coach', coachId }));
}
export const closeCandidateSession = () => close('candidate');
export const closeCoachSession = () => close('coach');

/** For route handlers that answer with a NextResponse. */
export function setSessionCookie(res: NextResponse, which: 'candidate' | 'coach', raw: string): void {
  res.cookies.set(nameOf(which), raw, sessionCookieOptions);
}
