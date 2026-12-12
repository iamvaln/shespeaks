import { NextResponse, type NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

// Old coach sign-in links (sent by email before sign-in by code): they open nothing any more and lead to the sign-in page. No lookup,
// no cookie: the token in the URL is never read.
export async function GET(req: NextRequest) {
  return NextResponse.redirect(new URL('/admin/login', process.env.APP_URL || req.nextUrl.origin));
}
