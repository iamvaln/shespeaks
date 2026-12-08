'use client';
// Upload of a talk's portrait (one file) or stage photos (several), to /api/admin/talks/<id>/photos, then the fiche refreshes.
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export function TalkPhotoUpload({ talkId, portrait, label }: { talkId: number; portrait: boolean; label: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setMsg(null);
    let last: { ok: boolean; text: string } = { ok: true, text: '' };
    for (const file of Array.from(files)) {
      const fd = new FormData();
      fd.set('file', file);
      fd.set('portrait', portrait ? '1' : '0');
      try {
        const r = await fetch(`/api/admin/talks/${talkId}/photos`, { method: 'POST', body: fd });
        const j = (await r.json().catch(() => ({ ok: false, msg: 'Envoi impossible, réessaie.' }))) as { ok: boolean; msg: string };
        last = { ok: j.ok, text: j.ok ? j.msg : `${file.name} : ${j.msg}` };
      } catch {
        last = { ok: false, text: `${file.name} : envoi impossible, réessaie.` };
      }
      if (!last.ok) break;
    }
    setMsg(last);
    setBusy(false);
    if (input.current) input.current.value = '';
    router.refresh();
  }

  return (
    <div className="a-stack" style={{ gap: 6 }}>
      <label className="a-btn is-ghost" style={{ alignSelf: 'flex-start', cursor: busy ? 'wait' : 'pointer' }}>
        {busy ? 'Envoi…' : label}
        <input ref={input} type="file" accept="image/jpeg,image/png" multiple={!portrait} disabled={busy} hidden onChange={(e) => send(e.currentTarget.files)} />
      </label>
      {msg && <p role="status" className={`a-inline-msg${msg.ok ? '' : ' is-err'}`}>{msg.text}</p>}
    </div>
  );
}
