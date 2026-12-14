import { NextResponse, type NextRequest } from 'next/server';
import { get } from '@/lib/db';
import type { Photo } from '@/lib/data';
import { getCandidateFromSession } from '@/lib/session-cookies';
import { canCandidate, currentMember } from '@/lib/authz';
import { getObject, signedReadUrl, storageMode } from '@/lib/storage';

export const dynamic = 'force-dynamic';

// Photos are personal data: only the owner (cookie) or a team member who may view that candidate can read them; anyone else gets a 404.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const owner = await getCandidateFromSession();
  const m = owner ? null : await currentMember();
  const n = Number(id);
  const photo = Number.isInteger(n) && n > 0 && n <= 2147483647 ? await get<Photo>('SELECT * FROM photos WHERE id=?', n) : undefined;
  const allowed = !!photo && (owner ? owner.id === photo.candidate_id : !!m && (await canCandidate(m, 'candidates.view', photo.candidate_id)));
  if (!photo || !allowed) return new NextResponse('Not found', { status: 404 });
  if (storageMode() === 'supabase') {
    // Bytes never pass through the function (Vercel's 4.5 MB response cap): redirect to a short-lived signed URL.
    const url = await signedReadUrl(photo.filename, 300);
    if (!url) return new NextResponse('Not found', { status: 404 });
    return NextResponse.redirect(url, { status: 302, headers: { 'cache-control': 'private, no-store' } });
  }
  const data = await getObject(photo.filename);
  if (!data) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: { 'content-type': photo.mime, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' },
  });
}
