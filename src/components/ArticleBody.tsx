// The body of an article, from its text and its marks (src/lib/article-markup.ts): paragraphs, headings, quotes, images with their
// caption. React elements only, never HTML from the text. Used by the public page and by the editor's preview (no server-only import).
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { parseBody, type Inline } from '@/lib/article-markup';
import type { Locale } from '@/lib/questions';

export type BodyPhoto = { id: number; num: number; caption: string | null; captionLang: Locale | null };

/** `preview`: a link looks like one and shows its address, but does not leave the editor (and the text not yet saved). */
function inline(c: Inline[], preview: boolean): ReactNode {
  return c.map((x, i) => {
    if (x.t === 'text') return <Fragment key={i}>{x.v}</Fragment>;
    if (x.t === 'strong') return <strong key={i}>{inline(x.c, preview)}</strong>;
    if (x.t === 'em') return <em key={i}>{inline(x.c, preview)}</em>;
    if (preview) return <span key={i} className="ar-link" title={x.href}>{inline(x.c, preview)}</span>;
    return x.href.startsWith('/') ? <Link key={i} href={x.href}>{inline(x.c, preview)}</Link> : <a key={i} href={x.href}>{inline(x.c, preview)}</a>;
  });
}

/** `preview`: an image placed but missing says so (in the editor); on the public page it is simply left out. */
export function ArticleBody({ body, photos, lang, preview = false }: { body: string; photos: BodyPhoto[]; lang: Locale; preview?: boolean }) {
  return (
    <div className="ar-body">
      {parseBody(body).map((b, i) => {
        if (b.t === 'p') return <p key={i}>{inline(b.c, preview)}</p>;
        if (b.t === 'h') return <h2 key={i}>{inline(b.c, preview)}</h2>;
        if (b.t === 'quote') return <blockquote key={i}><p>{inline(b.c, preview)}</p></blockquote>;
        const p = photos.find((x) => x.num === b.num);
        if (!p) return preview ? <p key={i} className="ar-missing">[image {b.num}] : cette image n’existe pas (ou plus) dans l’article.</p> : null;
        const captionLang = p.captionLang && p.captionLang !== lang ? p.captionLang : undefined;
        return (
          <figure key={i}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/article-photos/${p.id}`} alt={p.caption ?? ''} lang={captionLang} loading="lazy" decoding="async" />
            {p.caption && <figcaption lang={captionLang}>{p.caption}</figcaption>}
          </figure>
        );
      })}
    </div>
  );
}
