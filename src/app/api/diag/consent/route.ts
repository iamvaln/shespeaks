import { NextResponse, type NextRequest } from 'next/server';
import { getCandidateFromSession } from '@/lib/session-cookies';
import { mayEditDossier } from '@/lib/admission';
import { run } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const c = await getCandidateFromSession();
  if (!c) return NextResponse.json({ error: 'no_session' }, { status: 401 });
  const { consent } = (await req.json().catch(() => ({}))) as { consent?: boolean };
  // once closed, an unfinished dossier gives nothing new; withdrawing her consent is always possible
  if (consent && !(await mayEditDossier(c))) return NextResponse.json({ error: 'closed' }, { status: 403 });
  await run('UPDATE candidates SET consent_photo=? WHERE id=?', consent ? 1 : 0, c.id);
  return NextResponse.json({ ok: true });
}
