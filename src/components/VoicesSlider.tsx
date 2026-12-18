'use client';
// The slider of the home page's voices: the list scrolls sideways (swipe, trackpad, keyboard on the links) and stops on a card; the two
// buttons move one card at a time and are hidden when every card is already in view. It never moves on its own.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

export function VoicesSlider({ prev, next, children }: { prev: string; next: string; children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const [edge, setEdge] = useState({ start: true, end: true });

  const update = useCallback(() => {
    const el = list.current;
    if (!el) return;
    setEdge({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  }, []);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', update); ro.disconnect(); };
  }, [update]);

  const move = (dir: 1 | -1) => {
    const el = list.current;
    const card = el?.firstElementChild as HTMLElement | null;
    if (!el || !card) return;
    const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: dir * (card.offsetWidth + gap), behavior: still ? 'auto' : 'smooth' });
  };

  return (
    <>
      <ul ref={list} className="lp-voices-list">{children}</ul>
      {!(edge.start && edge.end) && (
        <div className="lp-voices-nav">
          <button type="button" aria-label={prev} onClick={() => move(-1)} disabled={edge.start}><span aria-hidden="true">←</span></button>
          <button type="button" aria-label={next} onClick={() => move(1)} disabled={edge.end}><span aria-hidden="true">→</span></button>
        </div>
      )}
    </>
  );
}
