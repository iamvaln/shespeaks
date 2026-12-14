import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getLocale } from '@/lib/locale';
import { can, currentMember } from '@/lib/authz';
import { fmtDate, t } from '@/lib/i18n';
import { articleForPage } from '@/lib/articles';
import { articleShareMeta, langParam } from '@/lib/article-rules';
import { talkIdFromSlug } from '@/lib/proof';
import { appUrl } from '@/lib/mail';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { ArticleBody } from '@/components/ArticleBody';
import '../../landing.css';
import '../articles.css';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string | string[] }> };

/** `?lang=fr|en` fixes the page's language (a share link, a robot without cookie); without it, the site's rule (cookie, browser, French). */
async function load({ params, searchParams }: Props) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const asked = langParam(sp.lang);
  const pageLang = asked ?? (await getLocale());
  const id = talkIdFromSlug(slug);
  const m = id ? await currentMember() : null;
  const coach = !!m && can(m, 'articles.manage');
  const article = id ? await articleForPage(id, pageLang, coach) : null;
  return { slug, asked, pageLang, article };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { article: a } = await load(props);
  if (!a) return {};
  const meta = articleShareMeta({ title: a.title, lead: a.lead, imageId: a.shareImageId, slug: a.slug, lang: a.lang, hasOther: a.hasOther }, appUrl());
  return a.draft ? { ...meta, robots: { index: false, follow: false } } : meta;
}

export default async function ArticlePage(props: Props) {
  const { slug, asked, pageLang, article: a } = await load(props);
  if (!a) notFound(); // a draft (to the public) or no such article: the same answer
  if (a.slug !== slug) permanentRedirect(`/articles/${a.slug}${asked ? `?lang=${asked}` : ''}`);
  const d = t(pageLang).articles;
  const other = a.lang !== pageLang; // not written in the asked language: shown in its own, and said so
  return (
    <div className="landing-refresh" data-theme="clair" lang={pageLang}>
      <SiteHeader locale={pageLang} variant="landing" />
      <main id="main" className="lp-section">
        <div className="lp-wrap ar-page ar-article">
          <p style={{ margin: 0 }}><Link className="lp-link" href="/articles">← {d.back}</Link></p>
          {a.draft && <p className="ar-draft" role="status" lang="fr">Brouillon : invisible du public</p>}
          <article className="ar-page" lang={other ? a.lang : undefined}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {a.coverId ? <img className="ar-cover" src={`/api/article-photos/${a.coverId}`} alt={a.photos.find((p) => p.id === a.coverId)?.caption ?? ''} /> : null}
            <header className="ar-head">
              {a.date && <p className="ar-date" style={{ margin: 0 }}>{fmtDate(a.date, pageLang)}</p>}
              <h1 className="lp-h2 lp-h2-lg" style={{ margin: 0 }}>{a.title}</h1>
              <p className="ar-lead">{a.lead}</p>
              <p className="ar-by">{t(a.lang).articles.by}</p>
              {other && <p className="ar-other" lang={pageLang}>{d.inOther[a.lang]}</p>}
            </header>
            <ArticleBody body={a.body} photos={a.photos} lang={a.lang} />
          </article>
        </div>
      </main>
      <SiteFooter ellipse={false} locale={pageLang} />
    </div>
  );
}
