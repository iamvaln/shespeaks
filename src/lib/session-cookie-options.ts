// Names and options of the session cookies, free of next/* so they can be unit-tested. Read NODE_ENV at each call.
import { SESSION_MAX_DAYS } from './sessions.ts';

export type CookieKind = 'candidate' | 'coach';
const isProd = () => process.env.NODE_ENV === 'production';

/** __Host- in production: the browser then demands Secure, path=/ and no domain, on every Set-Cookie for that name, deletions included. */
export const cookieName = (which: CookieKind) => `${isProd() ? '__Host-' : ''}${which === 'candidate' ? 'ss_session' : 'ss_coach'}`;

export const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: isProd(),
  path: '/',
  maxAge: SESSION_MAX_DAYS * 86400,
});

/** To clear a cookie: the same attributes (a __Host- cookie without Secure is ignored by the browser) with an immediate expiry. */
export const clearedCookieOptions = () => ({ ...cookieOptions(), maxAge: 0 });
