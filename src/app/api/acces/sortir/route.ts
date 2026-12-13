import { NextResponse, type NextRequest } from 'next/server';
import { closeCandidateSession } from '@/lib/session-cookies';

export const dynamic = 'force-dynamic';

/** Sign out: the session is revoked, the cookie cleared, back to the home page. */
export async function POST(req: NextRequest) {
  await closeCandidateSession();
  return NextResponse.redirect(new URL('/', process.env.APP_URL || req.nextUrl.origin), 303);
}
