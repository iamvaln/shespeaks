// One-time login codes, for both doors: a candidate opening her space (or creating her dossier: `payload` holds what to create once the
// code is proven) and a coach signing in. Keyed by the mailbox the address delivers to and by purpose; stored as an HMAC, never in clear.
import crypto from 'node:crypto';
import { all, get, run, tx } from './db.ts';
import { mailboxKey } from './contact.ts';
import { secret } from './secret.ts';
import { hit, ipBucket, LOGIN_WINDOW_SEC, rateKey, VERIFY_MAX_PER_IP } from './ratelimit.ts';

export const CODE_TTL_MINUTES = 10;
export const CODE_MAX_TRIES = 5;
export const CODE_MAX_PER_IP = 20;

export type CodePurpose = 'candidate' | 'coach';
export type LoginCodeOutcome = { ok: true; payload: unknown } | { wrong: true } | { retryAfterSec: number };

/** HMAC-SHA256 (hex) of `purpose:mailbox:code`: what the table keeps. */
export const codeHash = (purpose: CodePurpose, mailbox: string, code: string): string =>
  crypto.createHmac('sha256', secret()).update(`${purpose}:${mailbox}:${code}`).digest('hex');

/** A new code for this mailbox and purpose; the previous one stops working. */
export async function issueLoginCode(i: { purpose: CodePurpose; email: string; payload?: unknown }): Promise<string> {
  const mailbox = mailboxKey(i.email);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const payload = i.payload === undefined ? null : JSON.stringify(i.payload);
  await tx(async () => {
    await run(`UPDATE login_codes SET used_at=(now() at time zone 'utc') WHERE purpose=? AND mailbox=? AND used_at IS NULL`, i.purpose, mailbox);
    await run(
      `INSERT INTO login_codes (purpose, mailbox, code_hash, payload, expires_at) VALUES (?, ?, ?, ?::text::jsonb, (now() at time zone 'utc') + interval '${CODE_TTL_MINUTES} minutes')`,
      i.purpose, mailbox, codeHash(i.purpose, mailbox, code), payload);
  });
  return code;
}

/**
 * The code typed for this email and purpose. Every wrong try counts against the live codes; after five they are void, and one address
 * cannot try more than a few codes per window: six digits are not guessed.
 */
export async function verifyLoginCode(i: { purpose: CodePurpose; email: string; code: string; ip: string }): Promise<LoginCodeOutcome> {
  const rate = i.purpose === 'candidate'
    ? await hit({ bucket: 'resume:ip', key: rateKey(ipBucket(i.ip)), max: CODE_MAX_PER_IP, windowSec: LOGIN_WINDOW_SEC })
    : await hit({ bucket: 'verify:ip', key: rateKey(ipBucket(i.ip)), max: VERIFY_MAX_PER_IP, windowSec: LOGIN_WINDOW_SEC });
  if (!rate.ok) return { retryAfterSec: rate.retryAfterSec };
  const typed = i.code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(typed)) return { wrong: true };
  const mailbox = mailboxKey(i.email);
  // Every try, right or wrong, spends one of the five tries atomically BEFORE the comparison: concurrent guesses cannot all read
  // « attempts = 0 ». The claim below re-checks the limit and the expiry, so a code voided meanwhile cannot be redeemed.
  const live = await all<{ id: number; code_hash: string; payload: unknown }>(
    `UPDATE login_codes SET attempts=attempts+1 WHERE purpose=? AND mailbox=? AND used_at IS NULL
       AND expires_at > (now() at time zone 'utc') AND attempts < ${CODE_MAX_TRIES} RETURNING id, code_hash, payload`, i.purpose, mailbox);
  const want = Buffer.from(codeHash(i.purpose, mailbox, typed));
  for (const l of live) {
    const b = Buffer.from(l.code_hash);
    if (want.length === b.length && crypto.timingSafeEqual(want, b)) {
      const used = await get<{ id: number }>(
        `UPDATE login_codes SET used_at=(now() at time zone 'utc') WHERE id=? AND used_at IS NULL AND attempts <= ${CODE_MAX_TRIES}
           AND expires_at > (now() at time zone 'utc') RETURNING id`, l.id);
      return used ? { ok: true, payload: l.payload } : { wrong: true };
    }
  }
  return { wrong: true };
}
