import type { Metadata } from 'next';
import { getLocale } from '@/lib/locale';
import { t } from '@/lib/i18n';
import { langParam } from '@/lib/article-rules';
import { CONTACT_EMAIL } from '@/lib/contact';
import { candidateOfToken, emailsOffSince } from '@/lib/emails-off';
import { STOP_EXAMPLE } from '@/lib/mail';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import '../landing.css';
import '../articles/articles.css';

// The « Ne plus recevoir ces emails » link of the reminders and the news. Opening it changes nothing (mail programs open links by
// themselves): she confirms with a button, no sign-in needed, and can come back on it here.
export const dynamic = 'force-dynamic';
type Props = { searchParams: Promise<{ d?: string | string[]; lang?: string | string[] }> };
const pageLang = async (sp: Props['searchParams']) => langParam((await sp).lang) ?? (await getLocale());

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return { title: t(await pageLang(searchParams)).emailsOff.title, robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

/** « a•••@gmail.com »: enough for her to recognise the address, no more for someone the email was forwarded to. */
const masked = (email: string) => { const [local, domain] = email.trim().split('@'); return `${local.slice(0, 1)}•••@${domain}`; };

export default async function EmailsOff({ searchParams }: Props) {
  const locale = await pageLang(searchParams);
  const d = t(locale).emailsOff;
  const { d: token } = await searchParams;
  const c = await candidateOfToken(token);
  const off = c ? !!(await emailsOffSince(c)) : false;
  return (
    <div className="landing-refresh" data-theme="clair" lang={locale} style={{ minHeight: '100vh' }}>
      <SiteHeader locale={locale} variant="landing" />
      <main id="main" className="lp-section">
        <div className="lp-wrap ar-page">
          <h1 className="lp-h2 lp-h2-lg">{!c ? d.title : off ? d.doneTitle : d.title}</h1>
          <div className="ar-body" style={{ maxWidth: '64ch' }}>
            {!c ? <p>{token === STOP_EXAMPLE ? d.example : d.invalid} <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></p> : (
              <>
                <p role="status">{(off ? d.done : d.ask)(masked(c.email))}</p>
                <p>{d.kept}</p>
                <form action="/api/desabonnement" method="post">
                  <input type="hidden" name="d" value={token as string} />
                  <input type="hidden" name="lang" value={locale} />
                  <button className={`lp-btn ${off ? 'lp-btn-outline' : 'lp-btn-amber'}`} name="choix" value={off ? 'reprendre' : 'arreter'}>{off ? d.resume : d.confirm}</button>
                </form>
              </>
            )}
          </div>
        </div>
      </main>
      <SiteFooter ellipse={false} locale={locale} />
    </div>
  );
}
