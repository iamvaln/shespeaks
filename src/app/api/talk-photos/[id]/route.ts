import { NextResponse, type NextRequest } from 'next/server';
import { canCandidate, currentMember } from '@/lib/authz';
import { getObject } from '@/lib/storage';
import { talkCandidateId, viewablePhoto } from '@/lib/talk-photos';
import { PHOTO_CACHE } from '@/lib/proof';

export const dynamic = 'force-dynamic';

// Stage photos of public talks, to anyone; an unpublished talk's photos to a member who may view its candidate. Anything else (unpublished talk, speaker no longer at
// « Jour J », a candidacy photo id) is a plain 404.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const m = await currentMember();
  let v = await viewablePhoto(id, !!m);
  if (v && !v.isPublic) {
    const cid = await talkCandidateId(v.photo.talk_id);
    if (!m || cid === null || !(await canCandidate(m, 'candidates.view', cid))) v = null;
  }
  const data = v ? await getObject(v.photo.filename) : null;
  if (!v || !data) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: { 'content-type': v.photo.mime, 'cache-control': v.isPublic ? PHOTO_CACHE.public : PHOTO_CACHE.private, 'x-content-type-options': 'nosniff' },
  });
}
