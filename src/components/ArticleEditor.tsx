'use client';
// The article editor of the coach space: per language a title, a chapô and a body with a toolbar that writes the marks at the cursor,
// and a preview of what the site will show. « Proposer la traduction » fills the other language (and the captions) in the form only:
// nothing is saved until « Enregistrer ».
import { useMemo, useRef, useState } from 'react';
import { InlineForm } from './InlineForm';
import { ArticleBody } from './ArticleBody';
import { compareMarkup, proposedCaption } from '@/lib/article-markup';
import { saveArticleAction, translateArticleAction } from '@/app/admin/actions';
import type { Locale } from '@/lib/questions';

export type EditorPhoto = { id: number; num: number; caption_fr: string; caption_en: string };
type Field = 'title' | 'lead' | 'body';
type Texts = Record<`${Field}_${Locale}`, string>;

const LANG_NAME: Record<Locale, string> = { fr: 'Français', en: 'English' };
const PROVIDER_NAME = { claude: 'Claude', openai: 'OpenAI' } as const;
const GRID = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16, alignItems: 'start' } as const;

/** Wraps the selection (or a placeholder) with `before` / `after`; with `line`, puts `before` at the start of the selected line. */
function edit(el: HTMLTextAreaElement, value: string, before: string, after = '', placeholder = '', line = false, atEnd = false): { value: string; start: number; end: number } {
  const e = el.selectionEnd;
  const s = atEnd ? e : el.selectionStart; // an image goes after the selection, never around it
  if (line) {
    const ls = value.lastIndexOf('\n', s - 1) + 1;
    const next = value.slice(0, ls) + before + value.slice(ls);
    return { value: next, start: s + before.length, end: e + before.length };
  }
  const sel = value.slice(s, e) || placeholder;
  const next = value.slice(0, s) + before + sel + after + value.slice(e);
  return { value: next, start: s + before.length, end: s + before.length + sel.length };
}

export function ArticleEditor({ id, sourceLang, initial, photos, providers }: {
  id: number; sourceLang: Locale; initial: Texts; photos: EditorPhoto[]; providers: ('claude' | 'openai')[];
}) {
  const other: Locale = sourceLang === 'fr' ? 'en' : 'fr';
  const order: Locale[] = [sourceLang, other];
  const [t, setT] = useState<Texts>(initial);
  const [caps, setCaps] = useState<Record<number, { fr: string; en: string }>>(() => Object.fromEntries(photos.map((p) => [p.id, { fr: p.caption_fr, en: p.caption_en }])));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const bodies = useRef<Record<Locale, HTMLTextAreaElement | null>>({ fr: null, en: null });
  const set = (k: keyof Texts, v: string) => setT((x) => ({ ...x, [k]: v }));
  const lost = useMemo(() => (t[`body_${other}`].trim() ? compareMarkup(t[`body_${sourceLang}`], t[`body_${other}`]) : []), [t, other, sourceLang]);

  function tool(lang: Locale, before: string, after = '', placeholder = '', line = false, atEnd = false) {
    const el = bodies.current[lang];
    if (!el) return;
    const r = edit(el, t[`body_${lang}`], before, after, placeholder, line, atEnd);
    set(`body_${lang}`, r.value);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(r.start, r.end); });
  }

  async function translate(provider: 'claude' | 'openai') {
    const filled = t[`title_${other}`] || t[`lead_${other}`] || t[`body_${other}`];
    if (filled && !confirm(`Le texte en ${other === 'en' ? 'anglais' : 'français'} sera remplacé par la traduction proposée (rien n’est enregistré avant « Enregistrer »). Continuer ?`)) return;
    setBusy(true);
    setNote(null);
    const fd = new FormData();
    fd.set('id', String(id));
    fd.set('provider', provider);
    for (const f of ['title', 'lead', 'body'] as const) fd.set(`${f}_${sourceLang}`, t[`${f}_${sourceLang}`]);
    for (const p of photos) fd.set(`caption_${sourceLang}_${p.id}`, caps[p.id]?.[sourceLang] ?? '');
    try {
      const r = await translateArticleAction(fd);
      if (!r.ok) { setNote({ ok: false, text: r.msg }); return; }
      setT((x) => ({ ...x, [`title_${other}`]: r.translation.title, [`lead_${other}`]: r.translation.lead, [`body_${other}`]: r.translation.body }));
      setCaps((c) => {
        const next = { ...c };
        for (const p of photos) {
          const tr = r.translation.captions.find((x) => x.num === p.num);
          if (tr) next[p.id] = { ...next[p.id], [other]: proposedCaption(tr.text, next[p.id]?.[other] ?? '') };
        }
        return next;
      });
      setNote({ ok: true, text: `Traduction proposée par ${PROVIDER_NAME[provider]} : relis-la et corrige-la, puis « Enregistrer ».` });
    } catch {
      setNote({ ok: false, text: 'La traduction n’a pas abouti. Réessaie dans un instant ; rien n’a changé.' });
    } finally {
      setBusy(false);
    }
  }

  const bodyPhotos = (lang: Locale) => photos.map((p) => ({ id: p.id, num: p.num, caption: caps[p.id]?.[lang]?.trim() || null, captionLang: lang }));

  return (
    <InlineForm action={saveArticleAction} className="a-stack" style={{ gap: 20 }}>
      <input type="hidden" name="id" value={id} />
      {order.map((lang) => (
        <section key={lang} className="a-card a-stack" aria-labelledby={`h-${lang}`}>
          <div className="a-row-between" style={{ flexWrap: 'wrap' }}>
            <h2 id={`h-${lang}`} className="a-h2" style={{ margin: 0 }}>{LANG_NAME[lang]}{lang === sourceLang ? ' · langue d’origine' : ' · traduction'}</h2>
            {lang === other && providers.length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {providers.map((p) => (
                  <button key={p} type="button" className="a-btn is-sm is-ghost" disabled={busy} onClick={() => translate(p)}>
                    {busy ? 'Traduction…' : `Proposer la traduction${providers.length > 1 ? ` (${PROVIDER_NAME[p]})` : ''}`}
                  </button>
                ))}
              </div>
            )}
          </div>
          {lang === other && providers.length === 0 && <p className="a-muted" style={{ margin: 0 }}>Traduction par IA non activée sur ce serveur (clé API manquante).</p>}
          {lang === other && note && <p role="status" className={`a-inline-msg${note.ok ? '' : ' is-err'}`} style={{ margin: 0 }}>{note.text}</p>}
          {lang === other && lost.length > 0 && (
            <div className="a-inline-msg is-err" role="status"><strong>À vérifier avant d’enregistrer :</strong><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{lost.map((w) => <li key={w}>{w}</li>)}</ul></div>
          )}
          <label className="a-label">Titre<input className="a-input" name={`title_${lang}`} value={t[`title_${lang}`]} onChange={(e) => set(`title_${lang}`, e.target.value)} maxLength={160} /></label>
          <label className="a-label">Chapô (2-3 lignes : la carte « À lire », la liste et l’aperçu des partages)
            <textarea className="a-textarea" name={`lead_${lang}`} value={t[`lead_${lang}`]} onChange={(e) => set(`lead_${lang}`, e.target.value)} maxLength={600} rows={3} /></label>
          <div style={GRID}>
            <div className="a-stack" style={{ gap: 6 }}>
              <span className="a-label" id={`body-l-${lang}`}>Texte</span>
              <div role="toolbar" aria-label={`Mise en forme (${LANG_NAME[lang]})`} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button type="button" className="a-btn is-sm is-ghost" onClick={() => tool(lang, '## ', '', '', true)}>Intertitre</button>
                <button type="button" className="a-btn is-sm is-ghost" onClick={() => tool(lang, '**', '**', 'texte en gras')}><strong>Gras</strong></button>
                <button type="button" className="a-btn is-sm is-ghost" onClick={() => tool(lang, '*', '*', 'texte en italique')}><em>Italique</em></button>
                <button type="button" className="a-btn is-sm is-ghost" onClick={() => tool(lang, '[', '](https://)', 'texte du lien')}>Lien</button>
                <button type="button" className="a-btn is-sm is-ghost" onClick={() => tool(lang, '> ', '', '', true)}>Citation</button>
                {photos.length > 0 && (
                  <select className="a-input" style={{ width: 'auto', minHeight: 32, padding: '2px 8px' }} aria-label="Insérer une image" value=""
                    onChange={(e) => { const n = e.target.value; if (n) tool(lang, `\n\n[image ${n}]\n\n`, '', '', false, true); }}>
                    <option value="">Image…</option>
                    {photos.map((p) => <option key={p.id} value={p.num}>Image {p.num}</option>)}
                  </select>
                )}
              </div>
              <textarea ref={(el) => { bodies.current[lang] = el; }} className="a-textarea" aria-labelledby={`body-l-${lang}`} name={`body_${lang}`} value={t[`body_${lang}`]}
                onChange={(e) => set(`body_${lang}`, e.target.value)} rows={22} maxLength={30000} style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 14 }} />
              <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>Une ligne vide sépare deux paragraphes. Une image se place seule sur sa ligne : <code>[image 2]</code>.</p>
            </div>
            <div className="a-stack" style={{ gap: 6 }}>
              <span className="a-label">Aperçu</span>
              <div className="ar-preview" lang={lang}>
                {t[`title_${lang}`] && <h1>{t[`title_${lang}`]}</h1>}
                {t[`lead_${lang}`] && <p className="ar-lead">{t[`lead_${lang}`]}</p>}
                <ArticleBody body={t[`body_${lang}`]} photos={bodyPhotos(lang)} lang={lang} preview />
              </div>
            </div>
          </div>
        </section>
      ))}
      {photos.length > 0 && (
        <section className="a-card a-stack" aria-labelledby="h-captions">
          <h2 id="h-captions" className="a-h2" style={{ margin: 0 }}>Légendes des images</h2>
          <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>Facultatives. Elles s’affichent sous l’image et la décrivent aux lecteurs d’écran.</p>
          {photos.map((p) => (
            <div key={p.id} style={{ display: 'grid', gridTemplateColumns: '72px 1fr', gap: 12, alignItems: 'start' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/article-photos/${p.id}`} alt={`Image ${p.num}`} width={72} height={72} style={{ objectFit: 'cover', borderRadius: 8 }} />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
                {order.map((lang) => (
                  <label key={lang} className="a-label" style={{ fontWeight: 400 }}>Image {p.num} · {LANG_NAME[lang]}
                    <input className="a-input" name={`caption_${lang}_${p.id}`} value={caps[p.id]?.[lang] ?? ''} maxLength={200}
                      onChange={(e) => setCaps((c) => ({ ...c, [p.id]: { ...c[p.id], [lang]: e.target.value } }))} />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
      <div className="a-actions"><button className="a-btn">Enregistrer</button></div>
    </InlineForm>
  );
}
