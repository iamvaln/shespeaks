import Link from 'next/link';
import type { Metadata } from 'next';
import { getLocale } from '@/lib/locale';
import { fmtDate, t } from '@/lib/i18n';
import { publicArticles } from '@/lib/articles';
import { orFallback } from '@/lib/fallback';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import '../landing.css';
import './articles.css';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const d = t(await getLocale()).articles;
  return { title: d.title, description: d.lead }; // the root layout adds « · SheSpeaks »
}

export default async function Articles() {
  const locale = await getLocale();
  const d = t(locale).articles;
  const articles = await orFallback(() => publicArticles(locale), [], 'articles'); // the database down: the empty state, never an error page
  return (
    <div className="landing-refresh" data-theme="clair">
      <SiteHeader locale={locale} variant="landing" />
      <main id="main" className="lp-section">
        <div className="lp-wrap ar-page">
          <div>
            <h1 className="lp-h2 lp-h2-lg">{d.title}</h1>
            <p className="lp-sub">{d.lead}</p>
          </div>
          {articles.length === 0 ? <p className="ar-empty">{d.empty}</p> : (
            <ul className="ar-cards">
              {articles.map((a) => {
                const lang = a.lang !== locale ? a.lang : undefined;
                return (
                  <li key={a.id}>
                    <Link href={`/articles/${a.slug}`} className={`ar-card${a.coverId ? '' : ' is-text'}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {a.coverId ? <img src={`/api/article-photos/${a.coverId}`} alt="" loading="lazy" decoding="async" /> : null}
                      <span className="ar-card-body">
                        {a.date && <span className="ar-date">{fmtDate(a.date, locale)}</span>}
                        <span className="ar-card-title" lang={lang}>{a.title}</span>
                        <span className="ar-card-lead" lang={lang}>{a.lead}</span>
                        {lang && <span className="ar-other">{d.inOther[a.lang]}</span>}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </main>
      <SiteFooter ellipse={false} />
    </div>
  );
}
