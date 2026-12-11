import { getLocale } from '@/lib/locale';
import { t } from '@/lib/i18n';
import type { Locale } from '@/lib/questions';

/** `locale`: the page's language when it is set by the page (`?lang`); otherwise the visitor's. */
export async function SiteFooter({ ellipse = true, locale }: { ellipse?: boolean; locale?: Locale }) {
  const d = t(locale ?? (await getLocale())).privacy;
  return (
    <footer className="site-footer">
      <div className="container">
        {ellipse && <div className="ellipse" aria-hidden="true" />}
        <div className="footer-row">
          <p className="label-s muted">SHESPEAKS BY TECHIES CONNECT&apos;</p>
          <nav className="footer-social" aria-label="Social links">
            <a className="footer-link" href="https://www.linkedin.com/in/iamnv/" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn — iamnv">LinkedIn ↗</a>
            <a className="footer-link" href="https://x.com/iam_n_v" target="_blank" rel="noopener noreferrer" aria-label="X — iam_n_v">X ↗</a>
          </nav>
          <a className="footer-link" href="/articles">Articles</a>
          <a className="footer-link" href="/confidentialite">{d.footer}</a>
          {/* the coach space is French only */}
          <a className="footer-link" href="/admin/login" lang="fr" rel="nofollow">Espace coach</a>
        </div>
      </div>
    </footer>
  );
}
