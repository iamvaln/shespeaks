import { NextResponse, type NextRequest } from 'next/server';
import { candidateOfToken, setEmailsOff } from '@/lib/emails-off';
import { STOP_EXAMPLE } from '@/lib/mail';

export const dynamic = 'force-dynamic';

const pageUrl = (req: NextRequest, token: string, lang: string) => {
  const url = new URL('/desabonnement', process.env.APP_URL || req.nextUrl.origin);
  url.searchParams.set('d', token);
  if (lang === 'fr' || lang === 'en') url.searchParams.set('lang', lang);
  return url;
};

/**
 * Two callers, both holding the token of her email (the only thing checked: no session is needed to stop receiving emails):
 * the mailbox's own « Se désabonner » button (RFC 8058: the token in the address, `List-Unsubscribe=One-Click` in the body), and the form
 * of /desabonnement, which may also take the refusal back.
 */
export async function POST(req: NextRequest) {
  const f = await req.formData().catch(() => new FormData());
  const field = (k: string) => { const v = f.get(k); return typeof v === 'string' ? v : ''; };
  const fromPage = field('choix') !== '';
  const token = (fromPage ? field('d') : req.nextUrl.searchParams.get('d')) ?? '';
  const c = await candidateOfToken(token);
  if (c) await setEmailsOff(c, field('choix') !== 'reprendre');
  if (fromPage) return NextResponse.redirect(pageUrl(req, token, field('lang')), 303); // the page reads what is recorded
  return NextResponse.json({ ok: !!c || token === STOP_EXAMPLE }, { status: c || token === STOP_EXAMPLE ? 200 : 400 });
}

/** A mail program without the one-click button opens the address: the page asks her to confirm (a link scanner must not refuse for her). */
export async function GET(req: NextRequest) {
  return NextResponse.redirect(pageUrl(req, req.nextUrl.searchParams.get('d') ?? '', ''), 303);
}
