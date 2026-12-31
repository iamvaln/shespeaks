// The wishes 2027: one message to the candidates of the first cohorts, sent by hand from Admin → Emails. One per mailbox, once: each send
// is written first in the journal of the reminders, like a calendar reminder (so no reminder goes to her the same day either).
import { all } from './db.ts';
import { mailboxKey } from './contact.ts';
import { claimCalendarReminder, releaseCalendarReminder } from './calendar-journal.ts';
import { emailsOff, stopToken } from './emails-off.ts';
import { candidateGreetings2027, sendMail, STOP_EXAMPLE } from './mail.ts';

const KEY = 'greetings:2027';
const KIND = 'greetings_2027';

export interface GreetingRecipient { id: number; name: string | null; email: string; status: string; locale: string; sent: boolean; off: boolean }

/** Every candidate with an address, whatever her status: one line per mailbox (her latest dossier), `sent` when any of them had it, `off` when she refuses the news. */
export async function greetingRecipients(): Promise<GreetingRecipient[]> {
  const rows = await all<Omit<GreetingRecipient, 'sent' | 'off'> & { taken: number }>(
    `SELECT c.id, c.name, trim(c.email) AS email, c.status, c.locale, (g.candidate_id IS NOT NULL)::int AS taken
     FROM candidates c LEFT JOIN calendar_reminders g ON g.candidate_id=c.id AND g.key=?
     WHERE trim(coalesce(c.email,'')) <> '' ORDER BY c.id DESC`, KEY);
  const off = await emailsOff();
  const boxes = new Map<string, GreetingRecipient>();
  for (const { taken, ...r } of rows) {
    const box = mailboxKey(r.email);
    const seen = boxes.get(box);
    if (seen) seen.sent ||= !!taken;
    else boxes.set(box, { ...r, sent: !!taken, off: off(r) });
  }
  return [...boxes.values()];
}

/** Sends to those of `ids` that are on the list, have not had it yet and do not refuse the news. A failed send is given back, so sending again retries it. */
export async function sendGreetings(ids: number[]): Promise<{ sent: number; logged: number; failed: number }> {
  const wanted = new Set(ids);
  const report = { sent: 0, logged: 0, failed: 0 };
  for (const r of await greetingRecipients()) {
    if (r.sent || r.off || !wanted.has(r.id)) continue;
    if (!(await claimCalendarReminder(r.id, KEY))) continue; // a second click took it
    const status = await sendMail({ ...candidateGreetings2027(stopToken(r)), to: r.email, kind: KIND, candidateId: r.id });
    if (status === 'failed') await releaseCalendarReminder(r.id, KEY);
    report[status]++;
  }
  return report;
}

/** The same message to the member who asks for it, before the real send. */
export const sendGreetingsTest = (to: string) => sendMail({ ...candidateGreetings2027(STOP_EXAMPLE), to, kind: `${KIND}_test` });
