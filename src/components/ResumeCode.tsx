'use client';
import { useState } from 'react';

type D = { codeLabel: string; codeSubmit: string; codeWrong: string; codeChange?: string; codeResend: string; codeResent: string; limited: string; retry: string; codeFatal?: string; codeClosed?: string };

/** The form's code step (end of « Ton profil »): the code creates, opens or updates her dossier; `resend` sends the answers again for a new code. */
export type FormCode = {
  resend: () => Promise<'ok' | 'limited' | 'error'>;
  onDone: () => void;
  /** only finished dossiers behind this address: the Wizard offers « Ouvrir mon espace » / « Commencer un nouveau parcours » with the code */
  onChoose: (code: string) => void;
};

/** Types back the code received by email: her dossier opens in this browser (a session), whatever browser it is. */
export function ResumeCode({ email, d, form }: { email: string; d: D; form?: FormCode }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  return (
    <div className="stack-sm">
      <form className="stack-sm" onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true); setMsg(null);
        const code = String(new FormData(e.currentTarget).get('code') ?? '');
        const r = await fetch(form ? '/api/diag/verify' : '/api/acces/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, code }) }).catch(() => null);
        const j = (await r?.json().catch(() => null)) as { ok?: boolean; next?: string; others?: number; choose?: boolean; fatal?: string; changeCode?: boolean } | null;
        if (form && j?.choose) { form.onChoose(code); return; }
        if (form && r?.ok && j?.ok) { form.onDone(); return; }
        if (!form && r?.ok && j?.ok && j.next) { window.location.assign(j.others ? '/acces/dossier' : j.next); return; } // several dossiers: she chooses
        setBusy(false);
        if (!form && j?.changeCode) { setMsg({ text: d.codeChange ?? d.codeWrong, ok: false }); return; } // a code that confirms a new email: typed on « Ton profil »
        if (form && j?.fatal) { setMsg({ text: j.fatal === 'closed' ? (d.codeClosed ?? d.retry) : (d.codeFatal ?? d.retry), ok: false }); return; } // the code was right, something else stopped the save
        setMsg({ text: r?.status === 429 ? d.limited : r && r.status < 500 ? d.codeWrong : d.retry, ok: false });
      }}>
        <label className="field">{d.codeLabel}
          <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required style={{ letterSpacing: '0.3em', fontSize: 20 }} />
        </label>
        <button className="btn" aria-disabled={busy || undefined}>{d.codeSubmit}</button>
      </form>
      <button type="button" className="link-btn" onClick={async () => {
        setMsg(null);
        if (form) {
          const got = await form.resend();
          setMsg(got === 'limited' ? { text: d.limited, ok: false } : got === 'ok' ? { text: d.codeResent, ok: true } : { text: d.retry, ok: false });
          return;
        }
        const r = await fetch('/api/acces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }).catch(() => null);
        setMsg(r?.status === 429 ? { text: d.limited, ok: false } : r?.ok ? { text: d.codeResent, ok: true } : { text: d.retry, ok: false });
      }}>{d.codeResend}</button>
      {msg && <p role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </div>
  );
}
