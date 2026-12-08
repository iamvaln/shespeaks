'use client';
// A talk's stage photos: thumbnails, and a full-size view (previous / next, Escape or « Fermer » to close).
import { useEffect, useRef, useState } from 'react';

export function Gallery({ ids, labels }: { ids: number[]; labels: { title: string; open: string[]; photo: string[]; close: string; prev: string; next: string } }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (at === null && d.open) d.close();
    if (at !== null && !d.open) d.showModal();
  }, [at]);
  const go = (step: number) => setAt((i) => (i === null ? i : (i + step + ids.length) % ids.length));
  return (
    <>
      <ul className="tk-gallery">
        {ids.map((id, i) => (
          <li key={id}>
            <button type="button" onClick={() => setAt(i)} aria-label={labels.open[i]}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/talk-photos/${id}`} alt="" loading="lazy" decoding="async" />
            </button>
          </li>
        ))}
      </ul>
      <dialog ref={dialog} className="tk-lightbox" aria-label={labels.title} onClose={() => setAt(null)} onKeyDown={(e) => { if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); }}
        onClick={(e) => { if (e.target === e.currentTarget) setAt(null); }}>
        {at !== null && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/talk-photos/${ids[at]}`} alt={labels.photo[at]} />
            <div className="tk-lightbox-bar">
              {ids.length > 1 && <button type="button" onClick={() => go(-1)} aria-label={labels.prev}>←</button>}
              <span aria-hidden="true">{at + 1} / {ids.length}</span>
              {ids.length > 1 && <button type="button" onClick={() => go(1)} aria-label={labels.next}>→</button>}
              <button type="button" onClick={() => setAt(null)}>{labels.close}</button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
