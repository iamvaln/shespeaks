import Link from 'next/link';
import { pageGate } from '@/lib/authz';
import { statusLabel } from '@/lib/db';
import { one } from '@/lib/admin-format';
import { greetingRecipients } from '@/lib/greetings';
import { candidateGreetings2027, mailConfigured, STOP_EXAMPLE } from '@/lib/mail';
import { PendingButton } from '@/components/PendingButton';
import { sendGreetingsAction, testGreetingsAction } from '../../../actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Vœux 2027' };

export default async function Wishes({ searchParams }: { searchParams: Promise<{ msg?: string | string[]; err?: string | string[] }> }) {
  const sp = await searchParams;
  const me = await pageGate('emails.send');
  const list = await greetingRecipients();
  const left = list.filter((r) => !r.sent && !r.off);
  const done = list.filter((r) => r.sent).length;
  const refused = list.filter((r) => !r.sent && r.off).length;
  const mail = candidateGreetings2027(STOP_EXAMPLE);
  const msg = one(sp.msg);
  const err = one(sp.err);
  return (
    <div className="a-page" style={{ gap: 20 }}>
      <div>
        <Link href="/admin/emails" className="a-more">Retour aux emails</Link>
        <h1 className="a-h1" style={{ margin: '8px 0 0' }}>Vœux 2027</h1>
        <p className="a-muted" style={{ margin: '8px 0 0', maxWidth: '80ch' }}>Chaque candidate reçoit son propre email, une seule fois. {done > 0 && `Déjà envoyé à ${done} sur ${list.length}.`}</p>
      </div>
      {msg && <div className="flash" role="status" style={{ margin: 0 }}>{msg}</div>}
      {err && <div className="flash err" role="alert" style={{ margin: 0 }}>{err}</div>}
      {!mailConfigured() && <div className="flash err" role="alert" style={{ margin: 0 }}>Resend n’est pas configuré ici : rien ne partira, les emails seront seulement journalisés.</div>}

      <section className="a-card a-stack" aria-labelledby="h-preview">
        <h2 id="h-preview" className="a-h2">Aperçu</h2>
        <p style={{ margin: 0 }}><span className="a-muted">Objet : </span>{mail.subject}</p>
        <iframe title="Aperçu de l’email" srcDoc={mail.html} sandbox="" style={{ width: '100%', height: 560, border: '1px solid var(--line, #D9D7E2)', borderRadius: 8, background: '#F4F3F7' }} />
        <form action={testGreetingsAction}><PendingButton className="a-btn is-ghost" pendingLabel="Envoi du test…">M’envoyer un test ({me.email})</PendingButton></form>
      </section>

      <section className="a-card a-stack" aria-labelledby="h-to">
        <h2 id="h-to" className="a-h2">Destinataires</h2>
        {refused > 0 && <p className="a-muted" style={{ margin: 0 }}>{refused} candidate{refused > 1 ? 's ne sont pas listées : elles ne veulent' : ' n’est pas listée : elle ne veut'} plus recevoir de nouvelles par email.</p>}
        {left.length === 0 ? <p className="a-muted" style={{ margin: 0 }}>{list.length ? (refused ? 'Plus personne à qui l’envoyer.' : 'Toutes les candidates l’ont reçu.') : 'Aucune candidate avec une adresse email.'}</p> : (
          <form action={sendGreetingsAction} className="a-stack">
            <p className="a-muted" style={{ margin: 0 }}>Décoche celles à qui tu ne veux pas l’envoyer (dossiers de test, par exemple).</p>
            {left.map((r) => (
              <label className="a-check" key={r.id}>
                <input type="checkbox" name="ids" value={r.id} defaultChecked />
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><strong>{r.name || 'Sans nom'}</strong> · {r.email} <span className="a-sub" style={{ whiteSpace: 'normal' }}>{statusLabel(r.status)}{r.locale === 'en' ? ' · dossier en anglais' : ''}</span></span>
              </label>
            ))}
            <div><PendingButton className="a-btn is-amber" pendingLabel="Envoi en cours, garde la page ouverte…" confirmText="Envoyer les vœux aux candidates cochées ? Un email parti ne peut pas être rattrapé.">Envoyer aux candidates cochées</PendingButton></div>
          </form>
        )}
      </section>
    </div>
  );
}
