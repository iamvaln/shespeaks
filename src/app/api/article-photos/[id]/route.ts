import { NextResponse, type NextRequest } from 'next/server';
import { can, currentMember } from '@/lib/authz';
import { getObject } from '@/lib/storage';
import { viewableArticlePhoto } from '@/lib/article-photos';
import { PHOTO_CACHE } from '@/lib/proof';

export const dynamic = 'force-dynamic';

// Images of published articles, to anyone; any article image to a member who manages articles (their draft preview). Anything else is a plain 404.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const m = await currentMember();
  const v = await viewableArticlePhoto(id, !!m && can(m, 'articles.manage'));
  const data = v ? await getObject(v.photo.filename) : null;
  if (!v || !data) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: { 'content-type': v.photo.mime, 'cache-control': v.isPublic ? PHOTO_CACHE.public : PHOTO_CACHE.private, 'x-content-type-options': 'nosniff' },
  });
}
