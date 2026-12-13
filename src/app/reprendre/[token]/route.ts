import { NextResponse, type NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

// Old personal links (sent by email before sign-in by code): they open nothing any more. She is sent to the sign-in page with a
// notice. No lookup, no cookie: the token in the URL is never read.
export async function GET(req: NextRequest) {
  return NextResponse.redirect(new URL('/acces?lien=ancien', process.env.APP_URL || req.nextUrl.origin));
}
