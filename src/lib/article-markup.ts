// The body of an article: one text per language with a few marks, read into blocks the page renders as React elements (never HTML).
// What is recognised, and nothing else (the rest stays text, as typed):
//   blank line → new paragraph · `## x` → heading · `> x` → quote · a line holding only `[image N]` → image N of the article
//   `**x**` bold · `*x*` italic · `[label](https://… or /path)` link (any other target stays text)
// Pure, so the editor's preview, the public page and the translation check read the same thing.

export type Inline = { t: 'text'; v: string } | { t: 'strong'; c: Inline[] } | { t: 'em'; c: Inline[] } | { t: 'link'; href: string; c: Inline[] };
export type Block = { t: 'p'; c: Inline[] } | { t: 'h'; c: Inline[] } | { t: 'quote'; c: Inline[] } | { t: 'image'; num: number };

const IMAGE_LINE = /^\[image ([1-9]\d*)\]$/;
const LINK = /^\[([^\]\n]+)\]\(([^)\s]+)\)/;

/** A link target the site may follow: an https address, or a path of the site (not `//host`, which leaves it). Null otherwise. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  // browsers read a backslash as a slash (`/\evil.org` is `//evil.org`, another site) and drop tabs and newlines: none of them, ever
  if (!h || /[\\\s\u0000-\u001f\u007f]/.test(h)) return null;
  if (h.startsWith('/')) return h.startsWith('//') ? null : h;
  try {
    const u = new URL(h);
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password ? h : null;
  } catch {
    return null;
  }
}

function pushText(out: Inline[], v: string) {
  const last = out.at(-1);
  if (last?.t === 'text') last.v += v; else out.push({ t: 'text', v });
}

function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('**', i)) {
      const end = s.indexOf('**', i + 2);
      if (end > i + 2) { out.push({ t: 'strong', c: parseInline(s.slice(i + 2, end)) }); i = end + 2; continue; }
    } else if (s[i] === '*') {
      const end = s.indexOf('*', i + 1);
      if (end > i + 1 && s[end + 1] !== '*') { out.push({ t: 'em', c: parseInline(s.slice(i + 1, end)) }); i = end + 1; continue; }
    } else if (s[i] === '[') {
      const m = LINK.exec(s.slice(i));
      const href = m ? safeHref(m[2]) : null;
      if (m && href) { out.push({ t: 'link', href, c: parseInline(m[1]) }); i += m[0].length; continue; }
    }
    pushText(out, s[i]);
    i += 1;
  }
  return out;
}

export function parseBody(body: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ t: 'p', c: parseInline(para.join(' ')) });
    if (quote.length) blocks.push({ t: 'quote', c: parseInline(quote.join(' ')) });
    para = [];
    quote = [];
  };
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const img = IMAGE_LINE.exec(line);
    if (img) { flush(); blocks.push({ t: 'image', num: Number(img[1]) }); continue; }
    if (line.startsWith('## ') && line.slice(3).trim()) { flush(); blocks.push({ t: 'h', c: parseInline(line.slice(3).trim()) }); continue; }
    if (line.startsWith('>')) {
      if (para.length) { blocks.push({ t: 'p', c: parseInline(para.join(' ')) }); para = []; }
      quote.push(line.slice(1).trim());
      continue;
    }
    if (quote.length) { blocks.push({ t: 'quote', c: parseInline(quote.join(' ')) }); quote = []; }
    para.push(line);
  }
  flush();
  return blocks;
}

export type Signature = { images: number[]; links: string[]; headings: number; quotes: number };

function linksOf(c: Inline[], out: string[]) {
  for (const x of c) {
    if (x.t === 'link') out.push(x.href);
    if (x.t !== 'text') linksOf(x.c, out);
  }
}

/** The marks of a body that a translation must keep: its images and link targets (sorted), its numbers of headings and quotes. */
export function signature(body: string): Signature {
  const s: Signature = { images: [], links: [], headings: 0, quotes: 0 };
  for (const b of parseBody(body)) {
    if (b.t === 'image') { s.images.push(b.num); continue; }
    if (b.t === 'h') s.headings += 1;
    if (b.t === 'quote') s.quotes += 1;
    linksOf(b.c, s.links);
  }
  s.images.sort((a, b) => a - b);
  s.links.sort();
  return s;
}

/** What is in `a` and not in `b`, counting repeats. */
function minus<T>(a: T[], b: T[]): T[] {
  const left = [...b];
  return a.filter((x) => { const k = left.indexOf(x); if (k < 0) return true; left.splice(k, 1); return false; });
}

/** What a translation lost or added of the original's marks, as warnings for the coach; [] when they match. */
export function compareMarkup(source: string, translated: string): string[] {
  const a = signature(source);
  const b = signature(translated);
  return [
    ...minus(a.images, b.images).map((n) => `L’image ${n} manque dans la traduction.`),
    ...minus(b.images, a.images).map((n) => `L’image ${n} apparaît en trop dans la traduction.`),
    ...minus(a.links, b.links).map((h) => `Le lien vers ${h} manque dans la traduction.`),
    ...minus(b.links, a.links).map((h) => `Le lien vers ${h} apparaît en trop dans la traduction.`),
    ...(a.headings !== b.headings ? [`${a.headings} intertitre(s) dans l’original, ${b.headings} dans la traduction.`] : []),
    ...(a.quotes !== b.quotes ? [`${a.quotes} citation(s) dans l’original, ${b.quotes} dans la traduction.`] : []),
  ];
}

/** Images the body places but the article no longer has (deleted since). */
export function missingImages(body: string, existing: number[]): number[] {
  return [...new Set(signature(body).images)].filter((n) => !existing.includes(n));
}

/** The caption a translation proposes, unless it proposes none: an empty proposal never erases a caption she wrote. */
export const proposedCaption = (proposed: string | undefined, current: string): string => (proposed?.trim() ? proposed : current);
