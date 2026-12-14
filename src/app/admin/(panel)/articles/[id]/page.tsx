import Link from 'next/link';
import { notFound } from 'next/navigation';
import { pageGate } from '@/lib/authz';
import { getArticle } from '@/lib/articles';
import { articlePhotos, MAX_ARTICLE_PHOTOS } from '@/lib/article-photos';
import { isWritten, translationStale } from '@/lib/article-rules';
import { missingImages } from '@/lib/article-markup';
import { talkSlug } from '@/lib/proof';
import { aiConfigured, openaiConfigured } from '@/lib/ai-topics';
import { appUrl } from '@/lib/mail';
import { ArticleEditor } from '@/components/ArticleEditor';
import { PhotoUpload } from '@/components/PhotoUpload';
import { InlineForm } from '@/components/InlineForm';
import { articlePhotoAction, deleteArticleAction, publishArticleAction } from '../../../actions';
import '@/app/(public)/articles/articles.css';

export const dynamic = 'force-dynamic';

export default async function ArticleAdmin({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string; err?: string }> }) {
  const { id: rawId } = await params;
  const sp = await searchParams;
  await pageGate('articles.manage');
  const id = Number(rawId);
  const a = await getArticle(id);
  if (!a) notFound();
  const photos = await articlePhotos(id);
  const nums = photos.map((p) => p.num);
  const missing = [...new Set([...missingImages(a.body_fr ?? '', nums), ...missingImages(a.body_en ?? '', nums)])].sort((x, y) => x - y);
  const slug = talkSlug(id, a[`title_${a.source_lang}`] ?? '');
  const link = (l: 'fr' | 'en') => `${appUrl().replace(/\/+$/, '')}/articles/${slug}?lang=${l}`;
  const providers = ([['claude', aiConfigured()], ['openai', openaiConfigured()]] as const).filter(([, on]) => on).map(([p]) => p);
  const s = (v: string | null) => v ?? '';

  return (
    <div className="a-page" style={{ gap: 20 }}>
      <div>
        <p style={{ margin: 0 }}><Link href="/admin/articles">← Articles</Link></p>
        <h1 className="a-h1" style={{ margin: '8px 0 0' }}>{a[`title_${a.source_lang}`] || 'Nouvel article'}</h1>
        <p className="a-muted" style={{ margin: '6px 0 0' }}>{a.published ? 'Publié' : 'Brouillon : invisible du public'} · écrit en {a.source_lang === 'fr' ? 'français' : 'anglais'} · signé « L’équipe SheSpeaks »</p>
      </div>
      {sp.msg && <div className="flash" role="status" style={{ margin: 0 }}>{sp.msg}</div>}
      {sp.err && <div className="flash err" role="alert" style={{ margin: 0 }}>{sp.err}</div>}
      {translationStale(a) && <div className="flash err" role="status" style={{ margin: 0 }}>La traduction est peut-être à revoir : le texte d’origine a changé depuis qu’elle a été enregistrée.</div>}
      {missing.length > 0 && <div className="flash err" role="status" style={{ margin: 0 }}>Image{missing.length > 1 ? 's' : ''} placée{missing.length > 1 ? 's' : ''} dans le texte mais supprimée{missing.length > 1 ? 's' : ''} : {missing.map((n) => `[image ${n}]`).join(', ')}. Elle{missing.length > 1 ? 's' : ''} ne s’affiche{missing.length > 1 ? 'nt' : ''} pas sur le site.</div>}

      <section className="a-card a-stack" aria-labelledby="h-pub">
        <h2 id="h-pub" className="a-h2" style={{ margin: 0 }}>Publication</h2>
        <InlineForm action={publishArticleAction} className="a-stack">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="on" value={a.published ? '0' : '1'} />
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className={`a-btn${a.published ? ' is-ghost' : ''}`}>{a.published ? 'Dépublier' : 'Publier sur le site'}</button>
            <Link href={`/articles/${slug}?lang=${a.source_lang}`} target="_blank">{a.published ? 'Voir l’article' : 'Aperçu sur le site'}</Link>
          </div>
        </InlineForm>
        {a.published ? (
          <div className="a-stack" style={{ gap: 8 }}>
            <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>Liens à partager : chacun ouvre l’article et son aperçu (LinkedIn, WhatsApp) dans sa langue.</p>
            {(['fr', 'en'] as const).filter((l) => isWritten(a, l)).map((l) => (
              <label key={l} className="a-label" style={{ fontWeight: 400 }}>Lien en {l === 'fr' ? 'français' : 'anglais'}
                <input className="a-input" readOnly value={link(l)}/>
              </label>
            ))}
          </div>
        ) : null}
      </section>

      <section className="a-card a-stack" aria-labelledby="h-img">
        <h2 id="h-img" className="a-h2" style={{ margin: 0 }}>Images ({photos.length}/{MAX_ARTICLE_PHOTOS})</h2>
        <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>Place une image dans le texte avec le menu « Image… » de la barre. La couverture (facultative) s’affiche en haut de l’article, sur sa carte et dans l’aperçu des partages.</p>
        {photos.length > 0 && (
          <div className="photo-admin is-wide">
            {photos.map((p) => (
              <figure key={p.id} className={p.is_cover ? 'is-cover' : undefined}>
                <a href={`/api/article-photos/${p.id}`} target="_blank" rel="noopener noreferrer">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/article-photos/${p.id}`} alt={`Image ${p.num}`} /></a>
                <figcaption className="a-sub">Image {p.num}{p.is_cover ? ' · couverture' : ''}</figcaption>
                <InlineForm action={articlePhotoAction} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <input type="hidden" name="id" value={id} /><input type="hidden" name="photo_id" value={p.id} />
                  {p.is_cover
                    ? <button className="a-btn is-sm is-ghost" name="op" value="uncover">Retirer la couverture</button>
                    : <button className="a-btn is-sm is-ghost" name="op" value="cover">Couverture</button>}
                  <button className="a-btn is-sm is-ghost" name="op" value="delete">Supprimer</button>
                </InlineForm>
              </figure>
            ))}
          </div>
        )}
        <PhotoUpload url={`/api/admin/articles/${id}/photos`} multiple label="Ajouter des images" />
      </section>

      <ArticleEditor
        id={id} sourceLang={a.source_lang} providers={[...providers]}
        initial={{ title_fr: s(a.title_fr), title_en: s(a.title_en), lead_fr: s(a.lead_fr), lead_en: s(a.lead_en), body_fr: s(a.body_fr), body_en: s(a.body_en) }}
        photos={photos.map((p) => ({ id: p.id, num: p.num, caption_fr: s(p.caption_fr), caption_en: s(p.caption_en) }))}
      />

      <details className="a-card">
        <summary className="a-label">Supprimer l’article</summary>
        <form action={deleteArticleAction} className="a-stack" style={{ marginTop: 12 }}>
          <input type="hidden" name="id" value={id} />
          <label className="a-label" style={{ fontWeight: 400 }}>Tape SUPPRIMER pour confirmer : l’article et ses images sont effacés.<input className="a-input" name="confirm" autoComplete="off" /></label>
          <div><button className="a-btn is-ghost">Supprimer définitivement</button></div>
        </form>
      </details>
    </div>
  );
}
