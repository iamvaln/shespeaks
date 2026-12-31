import type { Metadata } from 'next';
import { getLocale } from '@/lib/locale';
import { t } from '@/lib/i18n';
import { CONTACT_EMAIL } from '@/lib/contact';
import { langParam } from '@/lib/article-rules';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import '../landing.css';
import '../articles/articles.css';

// What SheSpeaks does with candidates' data (Cameroon law n° 2024/017). Static copy from i18n.ts; `?lang=fr|en` sets the page language.
const CONTACT = CONTACT_EMAIL;
type Props = { searchParams: Promise<{ lang?: string | string[] }> };
const pageLang = async (sp: Props['searchParams']) => langParam((await sp).lang) ?? (await getLocale());

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const d = t(await pageLang(searchParams)).privacy;
  return { title: d.title, description: d.lead };
}

/** A paragraph with the contact address as a mail link. */
function withContact(text: string) {
  const parts = text.split(CONTACT);
  return parts.flatMap((p, i) => (i === 0 ? [p] : [<a key={i} href={`mailto:${CONTACT}`}>{CONTACT}</a>, p]));
}

export default async function Privacy({ searchParams }: Props) {
  const locale = await pageLang(searchParams);
  const d = t(locale).privacy;
  return (
    <div className="landing-refresh" data-theme="clair" lang={locale}>
      <SiteHeader locale={locale} variant="landing" />
      <main id="main" className="lp-section">
        <div className="lp-wrap ar-page">
          <div>
            <h1 className="lp-h2 lp-h2-lg">{d.title}</h1>
            <p className="lp-sub">{d.lead}</p>
            <p className="ar-date">{d.updated}</p>
          </div>
          <div className="ar-body" style={{ maxWidth: '72ch' }}>
            {d.sections.map((s) => (
              <section key={s.h}>
                <h2>{s.h}</h2>
                {s.p.map((x) => <p key={x}>{withContact(x)}</p>)}
              </section>
            ))}
          </div>
        </div>
      </main>
      <SiteFooter ellipse={false} locale={locale} />
    </div>
  );
}
