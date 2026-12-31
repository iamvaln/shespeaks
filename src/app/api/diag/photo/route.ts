import { NextResponse, type NextRequest } from 'next/server';
import { getCandidateFromSession } from '@/lib/session-cookies';
import { mayEditDossier } from '@/lib/admission';
import { addPhoto, deletePhoto, photosOf } from '@/lib/photos';
import { touchCandidate } from '@/lib/data';
import { storageMode } from '@/lib/storage';
import { photoUploaded } from '@/lib/proposals';

export const dynamic = 'force-dynamic';
const list = async (id: number) => (await photosOf(id)).map((p) => ({ id: p.id, width: p.width, height: p.height, size: p.size }));

// Local-dev upload path (multipart through the server). On Vercel/Supabase photos go browser → Storage
// directly (see ./sign and ./commit) because function request bodies are capped at ~4.5 MB.
export async function POST(req: NextRequest) {
  const c = await getCandidateFromSession();
  if (!c) return NextResponse.json({ error: 'no_session' }, { status: 401 });
  if (!(await mayEditDossier(c))) return NextResponse.json({ error: 'closed' }, { status: 403 });
  if (storageMode() === 'supabase') return NextResponse.json({ error: 'use_direct_upload' }, { status: 400 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'empty' }, { status: 400 });
  const r = await addPhoto(c.id, Buffer.from(await file.arrayBuffer()));
  if (r.error) return NextResponse.json({ error: r.error }, { status: r.error === 'too_big' ? 413 : 422 });
  await touchCandidate(c.id);
  // answering the coach's photo request must never break the upload itself
  try { await photoUploaded(c.id); } catch (e) { console.error('photoUploaded failed', e); }
  return NextResponse.json({ photos: await list(c.id) });
}

// Taking a photo back stays possible whatever the day: closing stops what is added, not what she withdraws.
export async function DELETE(req: NextRequest) {
  const c = await getCandidateFromSession();
  if (!c) return NextResponse.json({ error: 'no_session' }, { status: 401 });
  const id = Number(req.nextUrl.searchParams.get('id'));
  if (Number.isInteger(id)) await deletePhoto(c.id, id);
  await touchCandidate(c.id);
  return NextResponse.json({ photos: await list(c.id) });
}
