import { NextResponse, type NextRequest } from 'next/server';
import { submitScreen } from '@/lib/diagnostic';
import { getLocale } from '@/lib/locale';
import { getCandidateFromSession } from '@/lib/session-cookies';
import { checkCreateIp, requestIp } from '@/lib/ratelimit';
import type { Answers } from '@/lib/questions';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  let body: { screen?: string; values?: Answers; startNew?: boolean };
  try {
    const raw = await req.text();
    if (raw.length > 100_000) return NextResponse.json({ ok: false, errors: {}, fatal: 'bad_request' }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, errors: {}, fatal: 'bad_request' }, { status: 400 });
  }
  if (!body.screen || typeof body.values !== 'object' || body.values === null) {
    return NextResponse.json({ ok: false, errors: {}, fatal: 'bad_request' }, { status: 400 });
  }
  const candidate = await getCandidateFromSession();
  // Starting the form (no session, or a cookie that matches none: a made-up one must not skip the limit). Counted in the
  // database so the limit holds across serverless instances.
  if (body.screen === 'profile' && !candidate) {
    const r = await checkCreateIp(requestIp(req.headers));
    if (!r.ok) return NextResponse.json({ ok: false, errors: {}, fatal: 'rate_limited' }, { status: 429, headers: { 'Retry-After': String(r.retryAfterSec) } });
  }
  const locale = await getLocale();
  const res = await submitScreen(candidate, body.screen, body.values, locale, requestIp(req.headers), body.startNew === true);
  // the code is on its way: the dossier does not exist yet (the same answer whether or not the address is known). `devCode` is there
  // only under `next dev`, set by submitScreen.
  if (!res.ok && res.fatal === 'code_needed') return NextResponse.json(res, { status: 202 });
  if (!res.ok) return NextResponse.json(res, { status: res.fatal === 'rate_limited' || res.fatal === 'email_rate_limited' ? 429 : res.fatal === 'closed' ? 403 : res.fatal ? 409 : 422 });
  return NextResponse.json({ ok: true, next: res.next, completed: res.completed });
}
