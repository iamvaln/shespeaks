import Link from 'next/link';
import type { Metadata } from 'next';
import { getLocale } from '@/lib/locale';
import { fmtDate, t } from '@/lib/i18n';
import { publicTalks } from '@/lib/talks';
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
  return (
    <div className="landing-refresh" data-theme="clair">
      <SiteHeader locale={locale} variant="landing" />
      <main id="main" className="lp-section">
        <div className="lp-wrap tk-page">
          <h1 className="lp-h2 lp-h2-lg">{d.title}</h1>
          <p className="lp-sub">{d.lead}</p>
          {talks.length === 0 && <p className="tk-empty">{d.empty}</p>}
          {/* One grid, most recent event first (the order of the list): grouped by event, a lone talk left its row empty. */}
          {talks.length > 0 && (
            <ul className="tk-cards">
              {talks.map((x) => (
                <li key={x.id}>
                  <Link href={`/talks/${x.slug}`} className="tk-card">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {x.portraitId ? <img src={`/api/talk-photos/${x.portraitId}`} alt="" loading="lazy" decoding="async" /> : <span className="tk-card-ph" aria-hidden="true" />}
                    <span className="tk-card-body">
                      <span className="tk-card-event">{x.event.name}{x.event.date ? <span>{fmtDate(x.event.date, locale)}</span> : null}</span>
                      <strong>{x.name}</strong>
                      {x.tagline && <span className="tk-card-tag" lang={x.lang.tagline ?? undefined}>{x.tagline}</span>}
                      <span className="tk-card-title" lang={x.lang.title ?? undefined}>{x.title}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
      <SiteFooter ellipse={false} />
    </div>
  );
}
