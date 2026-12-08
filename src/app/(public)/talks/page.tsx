import Link from 'next/link';
import type { Metadata } from 'next';
import { getLocale } from '@/lib/locale';
import { fmtDate, t } from '@/lib/i18n';
import { publicTalks, type PublicTalk } from '@/lib/talks';
import { orFallback } from '@/lib/fallback';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import '../landing.css';
import './talks.css';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const d = t(await getLocale()).talks;
  return { title: d.title, description: d.lead }; // the root layout adds « · SheSpeaks »
}

export default async function Talks() {
  const locale = await getLocale();
  const d = t(locale).talks;
  const talks = await orFallback(() => publicTalks(locale), [], 'talks'); // the database down: the empty state, never an error page
  // grouped by event, in the order of the list (most recent event first)
  const groups: { event: PublicTalk['event']; talks: PublicTalk[] }[] = [];
  for (const x of talks) {
    const g = groups.find((y) => y.event.id === x.event.id);
    if (g) g.talks.push(x); else groups.push({ event: x.event, talks: [x] });
  }
  return (
    <div className="landing-refresh" data-theme="clair">
      <SiteHeader locale={locale} variant="landing" />
      <main id="main" className="lp-section">
        <div className="lp-wrap tk-page">
          <h1 className="lp-h2 lp-h2-lg">{d.title}</h1>
          <p className="lp-sub">{d.lead}</p>
          {groups.length === 0 && <p className="tk-empty">{d.empty}</p>}
          {groups.map((g) => (
            <section key={g.event.id} className="tk-group" aria-labelledby={`ev-${g.event.id}`}>
              <h2 id={`ev-${g.event.id}`} className="tk-group-title">{g.event.name}{g.event.date ? <span> · {fmtDate(g.event.date, locale)}</span> : null}</h2>
              <ul className="tk-cards">
                {g.talks.map((x) => (
                  <li key={x.id}>
                    <Link href={`/talks/${x.slug}`} className="tk-card">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {x.portraitId ? <img src={`/api/talk-photos/${x.portraitId}`} alt="" loading="lazy" decoding="async" /> : <span className="tk-card-ph" aria-hidden="true" />}
                      <span className="tk-card-body">
                        <strong>{x.name}</strong>
                        {x.tagline && <span className="tk-card-tag" lang={x.lang.tagline ?? undefined}>{x.tagline}</span>}
                        <span className="tk-card-title" lang={x.lang.title ?? undefined}>{x.title}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </main>
      <SiteFooter ellipse={false} />
    </div>
  );
}
