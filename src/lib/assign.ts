// Who follows a candidate. A new candidate waits for an admin; assigning her writes coach_id and tells the person chosen.
import { run } from './db.ts';
import { getCandidate } from './data.ts';
import { assignableCoaches } from './team.ts';
import { appUrl, candidateAssignedEmail, sendMail } from './mail.ts';

type Outcome = { ok: true } | { ok: false; msg: string };

/** coachId null puts her back to « à attribuer ». The person chosen must be active with the coach role; assigning to oneself sends nothing. */
export async function assignCandidate(actor: { id: number; name: string }, candidateId: number, coachId: number | null): Promise<Outcome> {
  const c = await getCandidate(candidateId);
  if (!c) return { ok: false, msg: 'Candidate introuvable' };
  let chosen: { id: number; name: string; email: string } | undefined;
  if (coachId !== null) {
    chosen = (await assignableCoaches()).find((x) => x.id === coachId);
    if (!chosen) return { ok: false, msg: 'Choisis une personne active qui a le rôle coach.' };
  }
  await run('UPDATE candidates SET coach_id=? WHERE id=?', coachId, candidateId);
  if (chosen && chosen.id !== actor.id && c.coach_id !== chosen.id) {
    const m = candidateAssignedEmail(chosen.name, c.name || 'Une candidate', `${appUrl()}/admin/candidates/${candidateId}`);
    await sendMail({ ...m, to: chosen.email, kind: 'coach_assigned', candidateId });
  }
  return { ok: true };
}
