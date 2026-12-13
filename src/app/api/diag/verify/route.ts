import { NextResponse, type NextRequest } from 'next/server';
import { completeProfileWithCode } from '@/lib/diagnostic';
import { requestIp } from '@/lib/ratelimit';
import { getCandidateFromSession, openCandidateSession } from '@/lib/session-cookies';
import { revokeCandidateSessions } from '@/lib/sessions';

export const dynamic = 'force-dynamic';

/**
 * The code typed at the end of « Ton profil »: the dossier is created (or opened, or its email changed) and the session opens here,
 * proven (a code was typed). `{ choose: true }` = only finished dossiers: she chooses between her space and a new journey. An email
 * change code is refused (400, left unspent) unless this request carries the session of the dossier that asked for it.
 */
export async function POST(req: NextRequest) {
  const { email, code, startNew } = (await req.json().catch(() => ({}))) as { email?: unknown; code?: unknown; startNew?: unknown };
  // a change of email is completed only by the session of the dossier that asked for it
  const session = await getCandidateFromSession();
  const r = await completeProfileWithCode(
    typeof email === 'string' ? email.slice(0, 254) : '', typeof code === 'string' ? code.slice(0, 20) : '', requestIp(req.headers), startNew === true, session?.id);
  if ('retryAfterSec' in r) return NextResponse.json({ ok: false, retryAfter: r.retryAfterSec }, { status: 429, headers: { 'retry-after': String(r.retryAfterSec) } });
  if ('wrong' in r) return NextResponse.json({ ok: false }, { status: 400 });
  if ('choose' in r) return NextResponse.json({ ok: false, choose: true });
  if ('failed' in r) return NextResponse.json({ ok: false, fatal: r.fatal }, { status: r.fatal === 'closed' ? 403 : 409 });
  // a new address confirmed by a code: every session of that dossier (the old address's devices included) ends, this device gets a fresh one
  if (r.change) await revokeCandidateSessions(r.candidateId);
  await openCandidateSession(r.candidateId, { mailboxProven: true });
  return NextResponse.json({ ok: true, next: r.next });
}
