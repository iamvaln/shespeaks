'use client';
import { useState } from 'react';

type Item = { id: number; label: string; started: string; done: boolean; current: boolean };
type D = { chooseCurrent: string; chooseDone: string; chooseFailed: string };

/** The dossiers of her mailbox: choosing one moves the session to it (no new code), then goes to its space. */
export function DossierChoice({ items, d }: { items: Item[]; d: D }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="stack-sm">
      {items.map((i) => (
        <button key={i.id} type="button" className="btn" aria-disabled={busy || undefined} onClick={async () => {
          if (busy) return;
          setBusy(true); setFailed(false);
          const r = await fetch('/api/acces/choisir', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ candidateId: i.id }) }).catch(() => null);
          const j = (await r?.json().catch(() => null)) as { ok?: boolean; next?: string } | null;
          if (r?.ok && j?.ok && j.next) { window.location.assign(j.next); return; }
          setBusy(false); setFailed(true);
        }}>
          {i.label} · {i.started}{i.done ? ` · ${d.chooseDone}` : ''}{i.current ? ` · ${d.chooseCurrent}` : ''}
        </button>
      ))}
      {failed && <p role="alert">{d.chooseFailed}</p>}
    </div>
  );
}
