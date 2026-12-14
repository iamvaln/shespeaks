import { NextResponse, type NextRequest } from 'next/server';
import { can, canCandidate, currentMember } from '@/lib/authz';
import { MAX_BYTES } from '@/lib/photos';
import { addTalkPhoto, MAX_TALK_PHOTOS, talkCandidateId } from '@/lib/talk-photos';

export const dynamic = 'force-dynamic';

const MESSAGES: Record<string, string> = {
  too_many: `${MAX_TALK_PHOTOS} photos sur scène au maximum : retires-en une d’abord.`,
  too_big: 'Fichier trop lourd (10 Mo maximum).',
  bad_type: 'Format non accepté : JPG ou PNG uniquement.',
  empty: 'Fichier vide.',
};

/** A coach adds a stage photo (`file`) or the portrait (`portrait=1`) to a talk. Answers { ok, msg }. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const m = await currentMember();
  if (!m) return NextResponse.json({ ok: false, msg: 'Connecte-toi à l’espace coach.' }, { status: 403 });
  const talkId = Number((await ctx.params).id);
  const candidateId = await talkCandidateId(talkId);
  if (candidateId === null || !can(m, 'talks.prepare') || !(await canCandidate(m, 'talks.prepare', candidateId))) return NextResponse.json({ ok: false, msg: 'Talk introuvable : enregistre d’abord le bloc.' }, { status: 404 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ ok: false, msg: 'Choisis une photo.' }, { status: 422 });
  if (file.size > MAX_BYTES) return NextResponse.json({ ok: false, msg: MESSAGES.too_big }, { status: 413 });
  const portrait = form?.get('portrait') === '1';
  const r = await addTalkPhoto(talkId, Buffer.from(await file.arrayBuffer()), { portrait });
  if (r.error) return NextResponse.json({ ok: false, msg: MESSAGES[r.error] ?? 'Envoi impossible.' }, { status: r.error === 'too_big' ? 413 : 422 });
  return NextResponse.json({ ok: true, msg: portrait ? 'Portrait enregistré' : 'Photo ajoutée' });
}
