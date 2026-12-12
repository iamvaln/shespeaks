import { NextResponse, type NextRequest } from 'next/server';
import { switchDossier } from '@/lib/access';
import { getCandidate } from '@/lib/data';
import { getCandidateSessionInfo, openCandidateSession } from '@/lib/session-cookies';

export const dynamic = 'force-dynamic';

/** Moves her session to another dossier of the same mailbox, without a new code. */
export async function POST(req: NextRequest) {
  const { candidate: c, mailboxProven } = await getCandidateSessionInfo();
  if (!c) return NextResponse.json({ error: 'no_session' }, { status: 401 });
  const { candidateId } = (await req.json().catch(() => ({}))) as { candidateId?: unknown };
  if (typeof candidateId !== 'number' || !(await switchDossier(c.id, candidateId, mailboxProven))) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  await openCandidateSession(candidateId, { mailboxProven: true });
  const target = await getCandidate(candidateId);
  return NextResponse.json({ ok: true, next: target?.completed_at ? '/plan' : '/interet' });
}
