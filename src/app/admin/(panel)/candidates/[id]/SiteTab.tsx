// « Sur le site »: what the public site shows of her talk (home testimonials, /talks, her talk page). Filled by the coach, with her consent.
import Link from 'next/link';
import { getSubject } from '@/lib/data';
import { HOME_MAX, newTalkDefaults, onHomeNames, QUOTE_MAX, talkForFiche } from '@/lib/talks';
import { talkPhotos, MAX_TALK_PHOTOS } from '@/lib/talk-photos';
import { talkSlug } from '@/lib/proof';
import { eventName } from '@/lib/data';
import { InlineForm } from '@/components/InlineForm';
import { EditButton, EditCancel } from '@/components/EditScope';
import { Fold } from '@/components/Fold';
import { TalkPhotoUpload } from '@/components/TalkPhotoUpload';
import { saveTalkAction, talkPhotoAction } from '../../../actions';

const PAIR = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 } as const;

function Pair({ label, name, fr, en, rows, max, hint }: { label: string; name: string; fr: string; en: string; rows?: boolean; max?: number; hint?: string }) {
  const field = (lang: 'fr' | 'en', v: string) => rows
    ? <textarea className="a-textarea" name={`${name}_${lang}`} defaultValue={v} maxLength={max ?? 2000} />
    : <input className="a-input" name={`${name}_${lang}`} defaultValue={v} maxLength={160} />;
  return (
    <fieldset className="a-stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
      <legend className="a-label" style={{ padding: 0 }}>{label}</legend>
      {hint && <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>{hint}</p>}
      <div style={PAIR}>
        <label className="a-label" style={{ fontWeight: 400 }}>Français{field('fr', fr)}</label>
        <label className="a-label" style={{ fontWeight: 400 }}>English{field('en', en)}</label>
      </div>
    </fieldset>
  );
}

/** `canPublish` (talks.publish): only then are « Publier » and « Mettre sur l’accueil » offered; the action ignores them otherwise. */
export async function SiteTab({ id, canPublish }: { id: number; canPublish: boolean }) {
  const { talk, event, candidate, refusal, offStage } = await talkForFiche(id);
  if (refusal || !candidate || !event) {
    return <Fold id="h-site" title="Sur le site"><p className="a-muted" style={{ margin: 0 }}>{refusal}</p></Fold>;
  }
  const subject = await getSubject(id);
  const d = newTalkDefaults(candidate, subject);
  const v = (x: string | null | undefined, fallback = '') => (talk ? x ?? '' : fallback);
  const photos = talk ? await talkPhotos(talk.id) : null;
  const onHome = canPublish ? await onHomeNames() : [];
  const name = talk?.public_name ?? d.public_name;

  return (
    <>
      <Fold id="h-site" title="Sur le site">
        <p className="a-muted" style={{ margin: 0 }}>Ce que le site public montre de son talk au {eventName(event)} : une citation de son témoignage sur l’accueil, sa carte dans Talks et sa page.</p>
        {offStage && <p className="a-inline-msg is-err" style={{ margin: 0 }}>Elle n’est plus à « Jour J » : son talk n’apparaît plus sur le site, même publié. Il y revient si elle repasse à « Jour J » et que « Publier » est coché.</p>}
        <InlineForm action={saveTalkAction} className="a-stack" watchEdits>
          <input type="hidden" name="id" value={id} />
          {canPublish ? (
            <label className="a-check"><input type="checkbox" name="published" value="1" defaultChecked={!!talk?.published} />
              <span><strong>Publier sur le site</strong><br /><span className="a-sub" style={{ whiteSpace: 'normal' }}>Seulement avec son accord.</span></span></label>
          ) : (
            <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>{talk?.published ? <strong>Publié sur le site.</strong> : <><strong>Pas encore publié.</strong> La publication revient aux admins, avec son accord, une fois ce bloc enregistré.</>}</p>
          )}
          {talk?.published && !offStage ? <p style={{ margin: 0 }}><Link href={`/talks/${talkSlug(talk.id, name)}`} target="_blank">Voir sa page</Link></p> : null}
          <label className="a-label">Nom public<input className="a-input" name="public_name" defaultValue={name} maxLength={80} placeholder="Prénom Nom, comme sur son affiche" /></label>
          <Pair label="Titre du talk" name="title" fr={v(talk?.title_fr)} en={v(talk?.title_en)}
            hint={`Vide : le titre de son sujet, « ${subject?.title || '—'} », dans la langue de son talk. Remplis l’autre langue pour le traduire.`} />
          <Pair label="Ligne de présentation" name="tagline" fr={v(talk?.tagline_fr)} en={v(talk?.tagline_en)} />
          <Pair label="Résumé du talk" name="summary" fr={v(talk?.summary_fr, d.summary_fr)} en={v(talk?.summary_en, d.summary_en)} rows />
          <Pair label="Témoignage" name="testimonial" fr={v(talk?.testimonial_fr)} en={v(talk?.testimonial_en)} rows />
          <Pair label="Citation pour l’accueil" name="quote" fr={v(talk?.quote_fr)} en={v(talk?.quote_en)} rows max={QUOTE_MAX}
            hint={`Une ou deux phrases copiées de son témoignage, sans les reformuler (${QUOTE_MAX} caractères au maximum). Elle s’affiche en haut de sa page, et sur l’accueil si son talk y est.`} />
          {canPublish && (
            <label className="a-check"><input type="checkbox" name="on_home" value="1" defaultChecked={!!talk?.on_home} />
              <span><strong>Mettre sur l’accueil</strong><br /><span className="a-sub" style={{ whiteSpace: 'normal' }}>{HOME_MAX} talks au maximum, publiés et avec une citation. Sur l’accueil en ce moment ({onHome.length}/{HOME_MAX}) : {onHome.length ? onHome.join(', ') : 'aucun'}.</span></span></label>
          )}
          <div className="a-actions"><EditButton kind="save" className="a-btn">Enregistrer</EditButton><EditCancel /></div>
        </InlineForm>
      </Fold>

      <Fold id="h-site-photos" title="Portrait et photos sur scène">
        {!talk || !photos ? <p className="a-muted" style={{ margin: 0 }}>Enregistre d’abord le bloc pour ajouter des photos.</p> : (
          <>
            <h3 className="a-label" style={{ margin: 0 }}>Portrait</h3>
            <p className="a-sub" style={{ margin: 0, whiteSpace: 'normal' }}>Pour les cartes et le haut de sa page, comme sur son affiche. Sans portrait, la première photo sur scène le remplace.</p>
            <div className="photo-admin">
              {photos.portrait && (
                <figure>
                  <a href={`/api/talk-photos/${photos.portrait.id}`} target="_blank" rel="noopener noreferrer">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/talk-photos/${photos.portrait.id}`} alt="Portrait" /></a>
                  <InlineForm action={talkPhotoAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="talk_id" value={talk.id} /><input type="hidden" name="photo_id" value={photos.portrait.id} />
                    <button className="a-btn is-sm is-ghost" name="op" value="delete">Retirer</button></InlineForm>
                </figure>
              )}
            </div>
            <TalkPhotoUpload talkId={talk.id} portrait label={photos.portrait ? 'Remplacer le portrait' : 'Ajouter un portrait'} />

            <h3 className="a-label" style={{ margin: '12px 0 0' }}>Photos sur scène ({photos.gallery.length}/{MAX_TALK_PHOTOS})</h3>
            <div className="photo-admin">
              {photos.gallery.map((p, i) => (
                <figure key={p.id}>
                  <a href={`/api/talk-photos/${p.id}`} target="_blank" rel="noopener noreferrer">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/talk-photos/${p.id}`} alt={`Photo ${i + 1}`} /></a>
                  <InlineForm action={talkPhotoAction} style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    <input type="hidden" name="id" value={id} /><input type="hidden" name="talk_id" value={talk.id} /><input type="hidden" name="photo_id" value={p.id} />
                    <button className="a-btn is-sm is-ghost" name="op" value="up" disabled={i === 0} aria-label={`Avancer la photo ${i + 1}`}>↑</button>
                    <button className="a-btn is-sm is-ghost" name="op" value="down" disabled={i === photos.gallery.length - 1} aria-label={`Reculer la photo ${i + 1}`}>↓</button>
                    <button className="a-btn is-sm is-ghost" name="op" value="delete">Retirer</button>
                  </InlineForm>
                </figure>
              ))}
            </div>
            {photos.gallery.length < MAX_TALK_PHOTOS && <TalkPhotoUpload talkId={talk.id} portrait={false} label="Ajouter des photos sur scène" />}
          </>
        )}
      </Fold>
    </>
  );
}
