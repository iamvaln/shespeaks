'use client';
import { useActionState } from 'react';
import { loginAction, verifyCodeAction } from '../actions';

/** Two steps: the email, then the code received by email (typed back here, never a link). */
export function LoginForm() {
  const [asked, ask, asking] = useActionState(loginAction, null);
  const [typed, verify, verifying] = useActionState(verifyCodeAction, null);
  const email = typed?.email ?? asked?.email ?? '';
  if (asked?.sent || typed) // `typed` too: without JavaScript the page is re-rendered from the last action only
    return (
      <form action={verify} className="stack">
        <input type="hidden" name="email" value={email} />
        <div className="flash" role="status">Si cette adresse correspond à un compte coach, un code de connexion vient d’y être envoyé. Il est valable 10 minutes.</div>
        {asked?.devCode && <p className="small">Mode développement : le code est <strong>{asked.devCode}</strong></p>}
        {typed?.wrong && <div className="flash err" role="alert">Ce code n’est pas valable. Vérifie-le ou demande-en un nouveau.</div>}
        {typed?.retryMinutes && <div className="flash err" role="alert">Trop d’essais. Réessaie dans {typed.retryMinutes} minute{typed.retryMinutes > 1 ? 's' : ''}.</div>}
        <div className="q" style={{ marginBottom: 0 }}>
          <label className="q-label" htmlFor="code">Code reçu par email</label>
          <p className="help">{email}</p>
          <input id="code" name="code" className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required autoFocus style={{ letterSpacing: '0.3em', fontSize: 20 }} />
        </div>
        <button className="btn" disabled={verifying}>{verifying ? 'Vérification…' : 'Me connecter'}</button>
        <a className="small" href="/admin/login">Utiliser une autre adresse ou demander un nouveau code</a>
      </form>
    );
  return (
    <form action={ask} className="stack">
      {asked?.retryMinutes && (
        <div className="flash err" role="alert">
          Trop de demandes de code. Vérifie ta boîte mail (le dernier code reste valable 10 minutes) ou réessaie dans {asked.retryMinutes} minute{asked.retryMinutes > 1 ? 's' : ''}.
        </div>
      )}
      <div className="q" style={{ marginBottom: 0 }}>
        <label className="q-label" htmlFor="email">Ton email de coach</label>
        <p className="help">On t’envoie un code à saisir ici, sans mot de passe.</p>
        <input id="email" name="email" type="email" required autoComplete="email" maxLength={254} defaultValue={asked?.email ?? ''} className="input" />
      </div>
      <button className="btn" disabled={asking}>{asking ? 'Envoi…' : 'Recevoir mon code'}</button>
    </form>
  );
}
