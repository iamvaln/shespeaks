import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getLocale } from '@/lib/locale';
import { fmtDate, t } from '@/lib/i18n';
import { publicTalk } from '@/lib/talks';
import { shareMeta, talkIdFromSlug } from '@/lib/proof';
import { appUrl } from '@/lib/mail';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { Gallery } from '@/components/Gallery';
import '../../landing.css';
import '../talks.css';

export const dynamic = 'force-dynamic';

async function load(slug: string) {
  const id = talkIdFromSlug(slug);
  const locale = await getLocale();
  const talk = id ? await publicTalk(id, locale) : null;
  return { talk, locale };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { talk, locale } = await load((await params).slug);
  if (!talk) return {};
  return shareMeta(talk, appUrl(), locale);
}

export default async function TalkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { talk, locale } = await load(slug);
  if (!talk) notFound(); // unpublished, no longer at « Jour J », or no such talk: the same answer
  if (talk.slug !== slug) permanentRedirect(`/talks/${talk.slug}`);
  const d = t(locale).talks;
  return (
    <div className="landing-refresh" data-theme="clair">
      <SiteHeader locale={locale} variant="landing" />
      <main id="main" className="lp-section">
        <article className="lp-wrap tk-page tk-talk">
          <p><Link className="lp-link" href="/talks">← {d.back}</Link></p>
          <header className="tk-talk-head">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {talk.portraitId ? <img src={`/api/talk-photos/${talk.portraitId}`} alt={talk.name} width={160} height={160} /> : null}
            <div>
              <p className="lp-eyebrow">{talk.event.name}{talk.event.date ? ` · ${fmtDate(talk.event.date, locale)}` : ''}</p>
              <h1 className="lp-h2 lp-h2-lg" lang={talk.lang.title ?? undefined}>{talk.title}</h1>
              <p className="tk-talk-who"><strong>{talk.name}</strong>{talk.tagline ? <span lang={talk.lang.tagline ?? undefined}> · {talk.tagline}</span> : null}</p>
            </div>
          </header>
          {talk.quote && <blockquote className="tk-pull"><p lang={talk.lang.quote ?? undefined}>{talk.quote}</p></blockquote>}
          {talk.summary && (
            <section aria-labelledby="h-summary"><h2 id="h-summary" className="tk-h3">{d.summary}</h2><p className="tk-text" lang={talk.lang.summary ?? undefined}>{talk.summary}</p></section>
          )}
          {talk.testimonial && (
            <section aria-labelledby="h-voice"><h2 id="h-voice" className="tk-h3">{d.testimonial}</h2><blockquote className="tk-quote"><p className="tk-text" lang={talk.lang.testimonial ?? undefined}>{talk.testimonial}</p></blockquote></section>
          )}
          {talk.photoIds.length > 0 && (
            <section aria-labelledby="h-photos"><h2 id="h-photos" className="tk-h3">{d.photos}</h2>
              <Gallery ids={talk.photoIds} labels={{ title: `${d.photos} · ${talk.name}`, open: talk.photoIds.map((_, i) => d.open(i + 1)), photo: talk.photoIds.map((_, i) => d.photo(i + 1, talk.photoIds.length)), close: d.close, prev: d.prev, next: d.next }} />
            </section>
          )}
        </article>
      </main>
      <SiteFooter ellipse={false} />
    </div>
  );
}
