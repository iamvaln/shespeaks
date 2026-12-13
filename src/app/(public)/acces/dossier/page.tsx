import { redirect } from 'next/navigation';
import { getLocale } from '@/lib/locale';
import { t, fmtDate } from '@/lib/i18n';
import { eventLabel, listEvents } from '@/lib/data';
import { dossiersOfProven } from '@/lib/access';
import { getCandidateSessionInfo } from '@/lib/session-cookies';
import { DossierChoice } from '@/components/DossierChoice';

export const dynamic = 'force-dynamic';
/** Choice of dossier when her mailbox has several (after the code, or from « Changer de dossier »): her session is required. */
export default async function Dossier() {
  const locale = await getLocale();
  const { candidate: c, mailboxProven } = await getCandidateSessionInfo();
  if (!c) redirect('/acces');
  const rows = await dossiersOfProven(c, mailboxProven);
  if (!rows.length) redirect(c.completed_at ? '/plan' : '/interet');
  const events = await listEvents();
  const d = t(locale).access;
  return (
    <div className="container narrow" style={{ padding: '32px 0 48px' }}>
      <div className="stack">
        <h1 className="display-l">{d.chooseTitle}</h1>
        <p>{d.chooseIntro}</p>
        <DossierChoice d={d} items={rows.map((r) => ({ id: r.id, label: eventLabel(r, events, locale), started: `${d.chooseStarted} ${fmtDate(r.created_at, locale)}`, done: !!r.completed_at, current: r.id === c.id }))} />
      </div>
    </div>
  );
}
