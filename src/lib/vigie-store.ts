// What the dossier keeps of Vigie's accepted verdict: written when a check is accepted, cleared by a coach.
import { get, run } from './db.ts';
import type { Candidate } from './data.ts';
import { mergeKept, type KeptVigie } from './vigie-decision.ts';

/**
 * Replaces the kept verdict and resets any earlier clearance: a new result is a new review. `keepClearance`: the re-check found no
 * reason that was not already stored, so a coach's clearance still holds.
 */
export async function saveVigieResult(candidateId: number, v: KeptVigie, opts: { keepClearance?: boolean } = {}): Promise<void> {
  await run(
    `UPDATE candidates SET vigie_check_id=?, vigie_verdict=?, vigie_reasons=?::text::jsonb, vigie_checked_at=(now() at time zone 'utc')
       ${opts.keepClearance ? '' : ', vigie_cleared_at=NULL, vigie_cleared_by=NULL'} WHERE id=?`,
    v.checkId, v.verdict, JSON.stringify(v.reasons), candidateId);
}

/**
 * Keeps the result of a re-check on an existing dossier: merged with what is stored now for the fields that were not re-checked
 * (mergeKept), the clearance kept unless the re-check found something new. `recheckedFields`: Vigie's names of the fields that changed.
 */
export async function saveVigieRecheck(candidateId: number, next: KeptVigie, recheckedFields: string[]): Promise<KeptVigie> {
  const stored = (await get<{ vigie_reasons: { code: string; field: string }[] | null }>(
    'SELECT vigie_reasons FROM candidates WHERE id=?', candidateId))?.vigie_reasons ?? null;
  const { kept, newReason } = mergeKept(stored, next, recheckedFields);
  await saveVigieResult(candidateId, kept, { keepClearance: !newReason });
  return kept;
}

/** A coach has looked at the review. Only a 'review' verdict can be cleared. */
export async function clearVigieReview(candidateId: number, coachId: number): Promise<void> {
  await run(
    `UPDATE candidates SET vigie_cleared_at=(now() at time zone 'utc'), vigie_cleared_by=? WHERE id=? AND vigie_verdict='review'`,
    coachId, candidateId);
}

export const needsReview = (c: Pick<Candidate, 'vigie_verdict' | 'vigie_cleared_at'>): boolean =>
  c.vigie_verdict === 'review' && !c.vigie_cleared_at;
