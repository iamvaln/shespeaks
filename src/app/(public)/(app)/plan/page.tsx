import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getLocale } from '@/lib/locale';
import { getCandidateSessionInfo } from '@/lib/session-cookies';
import { eventLabelFor, eventFor, getAnswers, getPhotos, getSubject } from '@/lib/data';
import { buildRoadmap } from '@/lib/roadmap';
import { RoadmapView } from '@/components/RoadmapView';
import { PlanPhotos } from '@/components/PlanPhotos';
import { getSetting } from '@/lib/db';
import { t, fmtDate } from '@/lib/i18n';
import { journeyOf, listProposals } from '@/lib/proposals';
import { listMessages } from '@/lib/messages';
import type { SubjectPayload } from '@/lib/journey';
import { JourneyPanel } from '@/components/JourneyPanel';
import { dossiersOfProven } from '@/lib/access';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getLocale()) === 'fr' ? 'Ton plan de route' : 'Your roadmap' };
}

export default async function PlanPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const sp = await searchParams;
  const locale = await getLocale();
  const { candidate: c, mailboxProven } = await getCandidateSessionInfo();
  if (!c) redirect('/acces');
  if (!c.completed_at || !c.branch) redirect('/interet');
  const d = t(locale).plan;
  const others = (await dossiersOfProven(c, mailboxProven)).filter((r) => r.id !== c.id).length;
  const [answers, sub, photos, ev, j, proposals, messages] = await Promise.all([getAnswers(c.id), getSubject(c.id), getPhotos(c.id), eventFor(c), journeyOf(c.id), listProposals(c.id), listMessages(c.id)]);
  const rm = buildRoadmap({
    answers, branch: c.branch, locale,
    subjectTitle: sub?.title, event: ev, eventName: await eventLabelFor(c, locale),
  });
  // the submission block shows the frozen copy she approved, never the live subject
  const approved = ([...proposals].reverse().find((x) => x.kind === 'sujet' && x.response === 'approuvee')?.payload ?? null) as SubjectPayload | null;
  const validated = photos.find((p) => p.id === c.selected_photo_id);
  const photo = validated ?? photos[0];

  return (
    <div className="container narrow" style={{ paddingBottom: 40 }}>
      <div className="stack">
        <p className="label" style={{ marginTop: 24 }}>{d.done}</p>
        <h1 className="display-l">{d.title}</h1>
        <div className="confirm" role="status">
          <div className="dot" aria-hidden="true">✓</div>
          <div>
            <h2>{d.confirmH}</h2>
            <p>{d.confirmP}{sp.done && c.email ? ` ${d.emailSent}` : ''}</p>
            {c.branch !== 'D' || sub?.application_state === 'a_soumettre' ? <p style={{ marginTop: 6 }}>{d.notYetApplication}</p> : null}
          </div>
        </div>

        {j && <JourneyPanel j={j} proposals={proposals} messages={messages} locale={locale} d={t(locale).journey} photoCount={photos.length} submit={{
          title: approved?.title ?? '', abstract: approved?.abstract ?? '', photoUrl: validated ? `/api/photos/${validated.id}` : null,
          cfpUrl: ev?.submission_url ?? null, cfpLabel: ev?.submission_label ?? null, deadline: ev?.cfp_close_date ? fmtDate(ev.cfp_close_date, locale) : null,
        }} />}

        {/* « À faire maintenant » above says what comes next: the roadmap's own next action would contradict it */}
        <RoadmapView rm={rm} locale={locale} hideNextAction={!!j} photoUrl={photo ? `/api/photos/${photo.id}` : null} internalDeadline={await getSetting('internal_deadline')} />

        <PlanPhotos initial={photos.map((p) => ({ id: p.id, width: p.width, height: p.height, size: p.size }))} consent={!!c.consent_photo} locale={locale} />

        <p className="small">{d.bookmarkEmail}</p>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          {others > 0 && <a className="small" href="/acces/dossier">{d.switchDossier}</a>}
          <form method="post" action="/api/acces/sortir"><button type="submit" className="link-btn small">{d.signOut}</button></form>
        </div>
      </div>
    </div>
  );
}
