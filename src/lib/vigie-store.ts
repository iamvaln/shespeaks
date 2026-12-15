// What the dossier keeps of Vigie's accepted verdict: written when a check is accepted, cleared by a coach.
import { run } from './db.ts';
import type { Candidate } from './data.ts';
import type { KeptVigie } from './vigie-decision.ts';

/** Replaces the kept verdict and resets any earlier clearance: a new result is a new review. */
export async function saveVigieResult(candidateId: number, v: KeptVigie): Promise<void> {
  await run(
    `UPDATE candidates SET vigie_check_id=?, vigie_verdict=?, vigie_reasons=?::text::jsonb, vigie_checked_at=(now() at time zone 'utc'),
       vigie_cleared_at=NULL, vigie_cleared_by=NULL WHERE id=?`,
    v.checkId, v.verdict, JSON.stringify(v.reasons), candidateId);
}

/** A coach has looked at the review. Only a 'review' verdict can be cleared. */
export async function clearVigieReview(candidateId: number, coachId: number): Promise<void> {
  await run(
    `UPDATE candidates SET vigie_cleared_at=(now() at time zone 'utc'), vigie_cleared_by=? WHERE id=? AND vigie_verdict='review'`,
    coachId, candidateId);
}

export const needsReview = (c: Pick<Candidate, 'vigie_verdict' | 'vigie_cleared_at'>): boolean =>
  c.vigie_verdict === 'review' && !c.vigie_cleared_at;
