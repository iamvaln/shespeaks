import { NextResponse, type NextRequest } from 'next/server';
import { can, currentMember } from '@/lib/authz';
import { MAX_BYTES } from '@/lib/photos';
import { getArticle } from '@/lib/articles';
import { addArticlePhoto, MAX_ARTICLE_PHOTOS } from '@/lib/article-photos';

export const dynamic = 'force-dynamic';

const MESSAGES: Record<string, string> = {
  too_many: `${MAX_ARTICLE_PHOTOS} images au maximum dans un article : retires-en une d’abord.`,
  too_big: 'Fichier trop lourd (10 Mo maximum).',
  bad_type: 'Format non accepté : JPG ou PNG uniquement.',
  empty: 'Fichier vide.',
};

/** A coach adds an image (`file`) to an article. Answers { ok, msg, num }. Through a route: server actions are capped at 2 Mo. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const m = await currentMember();
  if (!m) return NextResponse.json({ ok: false, msg: 'Connecte-toi à l’espace coach.' }, { status: 403 });
  const articleId = Number((await ctx.params).id);
  if (!can(m, 'articles.manage') || !(await getArticle(articleId))) return NextResponse.json({ ok: false, msg: 'Article introuvable.' }, { status: 404 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ ok: false, msg: 'Choisis une image.' }, { status: 422 });
  if (file.size > MAX_BYTES) return NextResponse.json({ ok: false, msg: MESSAGES.too_big }, { status: 413 });
  const r = await addArticlePhoto(articleId, Buffer.from(await file.arrayBuffer()));
  if (r.error) return NextResponse.json({ ok: false, msg: MESSAGES[r.error] ?? 'Envoi impossible.' }, { status: r.error === 'too_big' ? 413 : 422 });
  return NextResponse.json({ ok: true, msg: `Image ${r.num} ajoutée`, num: r.num });
}
