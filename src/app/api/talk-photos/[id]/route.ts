import { NextResponse, type NextRequest } from 'next/server';
import { getObject } from '@/lib/storage';
import { publicPhoto } from '@/lib/talk-photos';

export const dynamic = 'force-dynamic';

// Stage photos of public talks only: anything else (unpublished talk, speaker no longer at « Jour J », a candidacy photo id) is a plain 404.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const photo = await publicPhoto(Number((await ctx.params).id));
  const data = photo ? await getObject(photo.filename) : null;
  if (!photo || !data) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: { 'content-type': photo.mime, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' },
  });
}
