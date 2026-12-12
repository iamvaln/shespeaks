import { NextResponse, type NextRequest } from 'next/server';
import { signInCandidate } from '@/lib/access';
import { requestIp } from '@/lib/ratelimit';
import { openCandidateSession } from '@/lib/session-cookies';

export const dynamic = 'force-dynamic';

/** « Retrouver mon espace »: the code she received by email opens her dossier in this browser (a server-side session). */
export async function POST(req: NextRequest) {
  const { email, code } = (await req.json().catch(() => ({}))) as { email?: unknown; code?: unknown };
  const r = await signInCandidate(typeof email === 'string' ? email.slice(0, 254) : '', typeof code === 'string' ? code.slice(0, 20) : '', requestIp(req.headers));
  if ('retryAfterSec' in r) return NextResponse.json({ ok: false, retryAfter: r.retryAfterSec }, { status: 429, headers: { 'retry-after': String(r.retryAfterSec) } });
  if ('wrong' in r) return NextResponse.json({ ok: false }, { status: 400 });
  await openCandidateSession(r.candidateId, { mailboxProven: true });
  return NextResponse.json({ ok: true, next: r.next, others: r.others });
}
