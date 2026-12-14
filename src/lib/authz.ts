// The one place that decides whether a signed-in team member may do something. Every page, server action and route handler asks here:
// who is signed in (currentMember), then may she do this (can), on this candidate (canCandidate), or over which candidates (scopeOf).
// Refusal by default: an unknown candidate, one out of reach and a missing permission get the same answer. The roles and what they
// allow are fixed in permissions.ts; who holds them is in team_roles (team.ts).
import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { get } from './db.ts';
import type { Coach } from './data.ts';
import { reachOf, type Permission, type Role } from './permissions.ts';
import { readSession } from './sessions.ts';
import { COACH_COOKIE } from './session-cookies.ts';
import { rolesOf } from './team.ts';

export type Member = Coach & { roles: Role[] };
export type Scope = { kind: 'all' } | { kind: 'own'; coachId: number };

const LOGIN = '/admin/login';
const INT4_MAX = 2147483647;

/** A value that can be a row id (int4, positive); anything else names no row. */
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= INT4_MAX;

// cache(): the layout and the page of a request share one lookup
/** The member of this request's coach session: an active team member holding at least one role, or null (treated as no session). */
export const currentMember = cache(async (): Promise<Member | null> => {
  const s = await readSession((await cookies()).get(COACH_COOKIE)?.value); // refuses a member who is no longer active
  if (s?.subject !== 'coach') return null;
  const coach = await get<Coach>('SELECT * FROM coaches WHERE id=? AND active=1', s.coachId);
  if (!coach) return null;
  const roles = await rolesOf(coach.id);
  return roles.length ? { ...coach, roles } : null;
});

export function can(m: Member, p: Permission): boolean {
  return reachOf(m.roles, p) !== null;
}

/** May she do this on this candidate: the permission, then the candidate exists, then (reach own) she is its coach. */
export async function canCandidate(m: Member, p: Permission, candidateId: number): Promise<boolean> {
  const reach = reachOf(m.roles, p);
  if (!reach || !isId(candidateId)) return false;
  const row = await get<{ coach_id: number | null }>('SELECT coach_id FROM candidates WHERE id=?', candidateId);
  if (!row) return false;
  return reach === 'all' || row.coach_id === m.id;
}

/** Over which candidates this permission reaches, for lists and counts; null when she does not hold it. */
export function scopeOf(m: Member, p: Permission): Scope | null {
  const reach = reachOf(m.roles, p);
  if (reach === 'all') return { kind: 'all' };
  if (reach === 'own') return { kind: 'own', coachId: m.id };
  return null;
}

/** The SQL condition of a scope on the candidates aliased `alias`. Written into the query text, so both parts are checked first. */
export function scopeWhere(scope: Scope, alias = 'c'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`scopeWhere: bad alias ${JSON.stringify(alias)}`);
  if (scope.kind === 'all') return 'TRUE';
  if (!isId(scope.coachId)) throw new Error(`scopeWhere: bad coach id ${JSON.stringify(scope.coachId)}`);
  return `${alias}.coach_id = ${scope.coachId}`;
}

async function signedIn(): Promise<Member> {
  const m = await currentMember();
  if (!m) redirect(LOGIN);
  return m;
}

/** Server actions only: no member → the login page; refused → null (the caller answers « Introuvable »). Team API routes do not use gate(): they call currentMember() and answer 403/404 themselves. */
export async function gate(p: Permission): Promise<Member | null> {
  const m = await signedIn();
  return can(m, p) ? m : null;
}

/** Same, on one candidate: refused, missing or invalid id → null (the caller answers « Candidate introuvable »). */
export async function gateCandidate(p: Permission, candidateId: number): Promise<Member | null> {
  const m = await signedIn();
  return (await canCandidate(m, p, candidateId)) ? m : null;
}

/** Pages: no member → the login page; refused → 404. */
export async function pageGate(p: Permission): Promise<Member> {
  const m = await signedIn();
  if (!can(m, p)) notFound();
  return m;
}

/** Same, on one candidate: refused, missing or invalid id → 404. */
export async function pageGateCandidate(p: Permission, candidateId: number): Promise<Member> {
  const m = await signedIn();
  if (!(await canCandidate(m, p, candidateId))) notFound();
  return m;
}
