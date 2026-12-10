'use client';
// Sends one or several photos to an upload route of the coach space (`url`, extra form fields in `fields`), then refreshes the page.
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export function PhotoUpload({ url, fields = {}, multiple, label }: { url: string; fields?: Record<string, string>; multiple: boolean; label: string }) {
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
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      try {
        const r = await fetch(url, { method: 'POST', body: fd });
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
        <input ref={input} type="file" accept="image/jpeg,image/png" multiple={multiple} disabled={busy} hidden onChange={(e) => send(e.currentTarget.files)} />
      </label>
      {msg && <p role="status" className={`a-inline-msg${msg.ok ? '' : ' is-err'}`}>{msg.text}</p>}
    </div>
  );
}
