import Link from 'next/link';
import { pageGate } from '@/lib/authz';
import { listArticles } from '@/lib/articles';
import { fmtDate } from '@/lib/i18n';
import { createArticleAction } from '../../actions';

export const dynamic = 'force-dynamic';

const dayOf = (d: string | Date | null) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : null);

export default async function Articles({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  await pageGate('articles.manage');
  const articles = await listArticles();
  return (
    <div className="a-page" style={{ gap: 20 }}>
      <div>
        <h1 className="a-h1" style={{ margin: 0 }}>Articles</h1>
        <p className="a-muted" style={{ margin: '8px 0 0', maxWidth: '80ch' }}>Publiés sur le site, dans la page Articles ; le dernier publié s’affiche sur l’accueil (« À lire »). Tu écris dans une langue, l’IA propose la traduction dans l’autre.</p>
      </div>
      {sp.msg && <div className="flash" role="status" style={{ margin: 0 }}>{sp.msg}</div>}
      {sp.err && <div className="flash err" role="alert" style={{ margin: 0 }}>{sp.err}</div>}
      <form action={createArticleAction} className="a-card a-stack">
        <h2 className="a-h2" style={{ margin: 0 }}>Nouvel article</h2>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', gap: 20, flexWrap: 'wrap' }}>
          <legend className="a-label" style={{ padding: 0, marginBottom: 6 }}>J’écris en</legend>
          <label className="a-check"><input type="radio" name="source_lang" value="fr" defaultChecked /><span>Français</span></label>
          <label className="a-check"><input type="radio" name="source_lang" value="en" /><span>English</span></label>
        </fieldset>
        <div><button className="a-btn">Créer l’article</button></div>
      </form>
      {articles.length === 0 ? <p className="a-muted">Aucun article pour l’instant.</p> : (
        <ul className="a-card" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {articles.map((a) => (
            <li key={a.id} style={{ padding: '14px 24px', borderTop: '1px solid var(--line)' }}>
              <Link href={`/admin/articles/${a.id}`} style={{ fontWeight: 600 }}>{a[`title_${a.source_lang}`] || 'Sans titre'}</Link>
              <div className="a-sub">{a.published ? `Publié le ${fmtDate(dayOf(a.published_at), 'fr')}` : 'Brouillon'} · modifié le {fmtDate(dayOf(a.updated_at), 'fr')}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
