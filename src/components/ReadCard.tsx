// The home page's « À lire » card: the last published article, with its cover or, without one, a card made to stand on its own.
import Link from 'next/link';
import type { PublicArticle } from '@/lib/articles';
import type { Locale } from '@/lib/questions';
import { fmtDate, t } from '@/lib/i18n';
import { Icon } from './LandingIcons';

export function ReadCard({ article: a, locale }: { article: PublicArticle | null; locale: Locale }) {
  if (!a) return null;
  const d = t(locale).home.read;
  const lang = a.lang !== locale ? a.lang : undefined;
  return (
    <section className="lp-section lp-read" aria-labelledby="h-read">
      <div className="lp-wrap">
        <p className="lp-eyebrow" id="h-read">{d.eyebrow}</p>
        <Link href={`/articles/${a.slug}`} className={`lp-read-card${a.coverId ? '' : ' is-text'}`}>
          {/* the image fills the height the text gives the card, whatever its own shape */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.coverId ? <span className="lp-read-media"><img src={`/api/article-photos/${a.coverId}`} alt="" loading="lazy" decoding="async" /></span> : null}
          <span className="lp-read-body">
            {a.date && <span className="ar-date">{fmtDate(a.date, locale)}</span>}
            <span className="lp-read-title" lang={lang}>{a.title}</span>
            <span className="lp-read-lead" lang={lang}>{a.lead}</span>
            <span className="lp-read-cta">{d.cta} <Icon name="arrow" size={16} /></span>
          </span>
        </Link>
      </div>
    </section>
  );
}
