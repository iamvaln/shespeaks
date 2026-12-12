import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cookieName, cookieOptions, clearedCookieOptions } from '../src/lib/session-cookie-options.ts';

const inEnv = (env: string, fn: () => void) => {
  const prev = process.env.NODE_ENV;
  (process.env as Record<string, string>).NODE_ENV = env;
  try { fn(); } finally { (process.env as Record<string, string | undefined>).NODE_ENV = prev; }
};

test('production: __Host- names, Secure, path=/, no domain, also when clearing', () => {
  inEnv('production', () => {
    assert.equal(cookieName('candidate'), '__Host-ss_session');
    assert.equal(cookieName('coach'), '__Host-ss_coach');
    const set = cookieOptions();
    assert.equal(set.secure, true);
    assert.equal(set.maxAge, 30 * 86400);
    const cleared = clearedCookieOptions();
    assert.equal(cleared.secure, true);
    assert.equal(cleared.maxAge, 0);
    assert.equal(cleared.path, '/');
    assert.equal(cleared.httpOnly, true);
    assert.equal('domain' in cleared, false);
  });
});

test('development: plain names, not Secure', () => {
  inEnv('development', () => {
    assert.equal(cookieName('candidate'), 'ss_session');
    assert.equal(cookieName('coach'), 'ss_coach');
    assert.equal(clearedCookieOptions().secure, false);
  });
});
