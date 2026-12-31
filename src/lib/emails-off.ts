// « Ne plus recevoir ces emails »: the refusal of reminders and news. It is written on her dossier and holds for her mailbox: every dossier on
// the same mailbox follows it, also one started later. The emails her journey needs (codes, confirmation, exchanges) are not concerned.
import crypto from 'node:crypto';
import { all, run } from './db.ts';
import { getCandidate, type Candidate } from './data.ts';
import { mailboxKey } from './contact.ts';
import { secret } from './secret.ts';

type Who = { id: number; email: string | null };

const sign = (id: number, email: string) => crypto.createHmac('sha256', secret()).update(`emails-off:${id}:${mailboxKey(email)}`).digest('base64url').slice(0, 32);

/**
 * What her link carries: her dossier and a signature, bound to the mailbox it was sent to (after « Corriger son email », the links sent to
 * the old address stop working). It opens nothing but this choice: no session, no dossier.
 */
export const stopToken = (c: { id: number; email: string }): string => `${c.id}.${sign(c.id, c.email)}`;

/** The dossier a link stands for, or null when the link is not one of ours (any more). */
export async function candidateOfToken(token: unknown): Promise<(Candidate & { email: string }) | null> {
  const m = typeof token === 'string' ? /^([1-9]\d{0,8})\.([\w-]{32})$/.exec(token) : null;
  if (!m) return null;
  const c = await getCandidate(Number(m[1]));
  if (!c?.email) return null;
  return crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(sign(c.id, c.email))) ? { ...c, email: c.email } : null;
}

/** Who refused, read once per run: says whether this candidate, or her mailbox, is among them. */
export async function emailsOff(): Promise<(c: Who) => boolean> {
  const rows = await all<Who>('SELECT id, email FROM candidates WHERE emails_off_at IS NOT NULL');
  const ids = new Set(rows.map((r) => r.id));
  const boxes = new Set(rows.filter((r) => r.email).map((r) => mailboxKey(r.email!)));
  return (c) => ids.has(c.id) || (!!c.email && boxes.has(mailboxKey(c.email)));
}

/** Her dossier and the others on her mailbox. */
async function sameMailbox(c: Who): Promise<(Who & { emails_off_at: string | null })[]> {
  const box = c.email ? mailboxKey(c.email) : null;
  return (await all<Who & { emails_off_at: string | null }>('SELECT id, email, emails_off_at FROM candidates')).filter((r) => r.id === c.id || (!!box && !!r.email && mailboxKey(r.email) === box));
}

/** Since when she refuses (null: she does not). */
export async function emailsOffSince(c: Who): Promise<string | null> {
  return (await sameMailbox(c)).map((r) => r.emails_off_at).filter((d): d is string => !!d).sort()[0] ?? null;
}

/** Records the refusal, or takes it back, for every dossier on her mailbox. The date of a refusal already there is kept. */
export async function setEmailsOff(c: Who, off: boolean): Promise<void> {
  const ids = (await sameMailbox(c)).map((r) => r.id).join(','); // integers from the database: safe to write into the statement
  if (!ids) return;
  await run(`UPDATE candidates SET emails_off_at = ${off ? `COALESCE(emails_off_at, now() at time zone 'utc')` : 'NULL'} WHERE id IN (${ids})`);
}
