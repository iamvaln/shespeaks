// Server-side sessions: the cookie holds a random key, the database only its sha256. Pure DB, no next/* import (tested under node:test).
import crypto from 'node:crypto';
import { get, run, insert } from './db.ts';

export const SESSION_IDLE_DAYS = 7;
export const SESSION_MAX_DAYS = 30;
export const TOUCH_EVERY_MIN = 60;

export type SessionSubject = { subject: 'candidate'; candidateId: number } | { subject: 'coach'; coachId: number };

const hashKey = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
const NOW = "(now() at time zone 'utc')";

/** Opens a session and returns its raw key (the only copy: the database keeps the hash). `mailboxProven`: a correct login code opened it. */
export async function createSession(s: SessionSubject, opts: { mailboxProven?: boolean } = {}): Promise<string> {
  const raw = crypto.randomBytes(32).toString('base64url');
  await insert(
    `INSERT INTO sessions (token_hash, subject, candidate_id, coach_id, expires_at, mailbox_proven)
     VALUES (?, ?, ?, ?, ${NOW} + (? * interval '1 day'), ${opts.mailboxProven ? 'true' : 'false'})`, // a constant literal: a string parameter would reach a boolean column as 'f'
    hashKey(raw), s.subject, s.subject === 'candidate' ? s.candidateId : null, s.subject === 'coach' ? s.coachId : null, SESSION_MAX_DAYS,
  );
  return raw;
}

type Row = { id: number; subject: 'candidate' | 'coach'; candidate_id: number | null; coach_id: number | null; mailbox_proven: boolean; stale: boolean };

/** The live session behind a key, or null (unknown, revoked, idle, past its maximum, or its coach no longer active). */
export async function readSession(raw: string | undefined): Promise<(SessionSubject & { id: number; mailboxProven: boolean }) | null> {
  if (!raw) return null;
  const r = await get<Row>(
    `SELECT s.id, s.subject, s.candidate_id, s.coach_id, s.mailbox_proven, s.last_seen_at < ${NOW} - (? * interval '1 minute') AS stale
     FROM sessions s LEFT JOIN coaches c ON c.id = s.coach_id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL
       AND ${NOW} < s.expires_at
       AND ${NOW} < s.created_at + (? * interval '1 day')
       AND ${NOW} < s.last_seen_at + (? * interval '1 day')
       AND (s.subject = 'candidate' OR c.active = 1)`,
    TOUCH_EVERY_MIN, hashKey(raw), SESSION_MAX_DAYS, SESSION_IDLE_DAYS,
  );
  if (!r) return null;
  if (r.stale) await run(`UPDATE sessions SET last_seen_at = ${NOW} WHERE id = ?`, r.id);
  return r.subject === 'coach'
    ? { id: r.id, subject: 'coach', coachId: r.coach_id as number, mailboxProven: false }
    : { id: r.id, subject: 'candidate', candidateId: r.candidate_id as number, mailboxProven: r.mailbox_proven };
}

export async function revokeSession(raw: string): Promise<void> {
  await run(`UPDATE sessions SET revoked_at = ${NOW} WHERE token_hash = ? AND revoked_at IS NULL`, hashKey(raw));
}
export async function revokeCoachSessions(coachId: number): Promise<void> {
  await run(`UPDATE sessions SET revoked_at = ${NOW} WHERE coach_id = ? AND revoked_at IS NULL`, coachId);
}
export async function revokeCandidateSessions(candidateId: number): Promise<void> {
  await run(`UPDATE sessions SET revoked_at = ${NOW} WHERE candidate_id = ? AND revoked_at IS NULL`, candidateId);
}

/** Deletes the sessions revoked or expired more than 30 days ago; returns how many. */
export async function purgeSessions(): Promise<number> {
  return run(`DELETE FROM sessions WHERE revoked_at < ${NOW} - interval '30 days' OR expires_at < ${NOW} - interval '30 days'`);
}
