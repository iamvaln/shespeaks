// Server-side locale helper.
import { cookies, headers } from 'next/headers';
import { LANG_COOKIE } from './i18n.ts';
import type { Locale } from './questions.ts';

export async function getLocale(): Promise<Locale> {
  const c = (await cookies()).get(LANG_COOKIE)?.value;
  if (c === 'fr' || c === 'en') return c;
  const al = (await headers()).get('accept-language') ?? '';
  return /^\s*en/i.test(al) ? 'en' : 'fr';
}
