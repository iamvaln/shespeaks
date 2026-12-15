// Stage photos of a talk: a gallery and one portrait kept out of it, stored under talks/<talk id>/ in the uploads storage (backed up with
// the rest). Same checks as candidacy photos (type read from the bytes, 10 Mo). Public only while the talk is (PUBLIC_TALK_WHERE).
import crypto from 'node:crypto';
import { all, get, insert, run, tx } from './db.ts';
import { MAX_BYTES, sniff, type PhotoError } from './photos.ts';
import { putObject, removeObject } from './storage.ts';
import { forPublic, MAX_INPUT_PIXELS, MAX_SIDE } from './image.ts';
import { PUBLIC_TALK_WHERE } from './talks.ts';

export const MAX_TALK_PHOTOS = 12;
export { MAX_SIDE, MAX_INPUT_PIXELS };

export interface TalkPhoto {
  id: number; talk_id: number; filename: string; mime: string; size: number;
  width: number | null; height: number | null; position: number; is_portrait: number;
}

export async function addTalkPhoto(talkId: number, data: Buffer, opts: { portrait: boolean }): Promise<{ id?: number; error?: PhotoError }> {
  if (data.length === 0) return { error: 'empty' };
  if (data.length > MAX_BYTES) return { error: 'too_big' };
  const kind = sniff(data);
  if (!kind) return { error: 'bad_type' };
  if (!opts.portrait) {
    const n = (await get<{ n: number }>('SELECT COUNT(*)::int AS n FROM talk_photos WHERE talk_id = ? AND is_portrait = 0', talkId))!.n;
    if (n >= MAX_TALK_PHOTOS) return { error: 'too_many' };
  }
  const img = await forPublic(data);
  if (!img) return { error: 'bad_type' };
  const filename = `talks/${talkId}/${crypto.randomUUID()}.jpg`;
  await putObject(filename, img.data, 'image/jpeg');
  let old: TalkPhoto[] = [];
  let id: number;
  try {
    old = opts.portrait ? await all<TalkPhoto>('SELECT * FROM talk_photos WHERE talk_id = ? AND is_portrait = 1', talkId) : [];
    id = await tx(async () => {
      if (opts.portrait) await run('DELETE FROM talk_photos WHERE talk_id = ? AND is_portrait = 1', talkId);
      return insert(
        `INSERT INTO talk_photos (talk_id, filename, mime, size, width, height, position, is_portrait)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM talk_photos WHERE talk_id = ?), ?)`,
        talkId, filename, 'image/jpeg', img.data.length, img.width, img.height, talkId, opts.portrait ? 1 : 0,
      );
    });
  } catch (e) {
    // not recorded (talk deleted meanwhile, two portraits sent at once): the file would be served by nothing, ever
    await removeObject(filename).catch(() => {});
    throw e;
  }
  for (const p of old) await removeObject(p.filename);
  return { id };
}

/** Every stored file of a candidate (candidacy photos, photos of her talks): what to remove with her, the rows go by cascade. */
export async function filesOfCandidate(candidateId: number): Promise<string[]> {
  const rows = await all<{ filename: string }>(
    `SELECT filename FROM photos WHERE candidate_id = ?
     UNION ALL SELECT p.filename FROM talk_photos p JOIN talks t ON t.id = p.talk_id WHERE t.candidate_id = ?`,
    candidateId, candidateId,
  );
  return rows.map((r) => r.filename);
}

export async function deleteTalkPhoto(talkId: number, photoId: number): Promise<void> {
  const p = await get<TalkPhoto>('SELECT * FROM talk_photos WHERE id = ? AND talk_id = ?', photoId, talkId);
  if (!p) return;
  await run('DELETE FROM talk_photos WHERE id = ?', photoId);
  await removeObject(p.filename);
}

/** Swaps a gallery photo with its neighbour (-1: earlier, 1: later); nothing at either end. */
export async function moveTalkPhoto(talkId: number, photoId: number, dir: -1 | 1): Promise<void> {
  const { gallery } = await talkPhotos(talkId);
  const i = gallery.findIndex((p) => p.id === photoId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= gallery.length) return;
  const order = [...gallery];
  [order[i], order[j]] = [order[j], order[i]];
  await tx(async () => {
    for (const [k, p] of order.entries()) await run('UPDATE talk_photos SET position = ? WHERE id = ?', k + 1, p.id);
  });
}

export async function talkPhotos(talkId: number): Promise<{ portrait: TalkPhoto | null; gallery: TalkPhoto[] }> {
  const rows = await all<TalkPhoto>('SELECT * FROM talk_photos WHERE talk_id = ? ORDER BY position, id', talkId);
  return { portrait: rows.find((p) => p.is_portrait) ?? null, gallery: rows.filter((p) => !p.is_portrait) };
}

/** A stage photo, only while its talk is public; null otherwise, exactly like an id that does not exist. */
export async function publicPhoto(photoId: number): Promise<TalkPhoto | null> {
  if (!Number.isInteger(photoId) || photoId <= 0) return null;
  return (await get<TalkPhoto>(
    `SELECT p.* FROM talk_photos p JOIN talks t ON t.id = p.talk_id JOIN candidates c ON c.id = t.candidate_id JOIN devfest_events e ON e.id = t.event_id
      WHERE p.id = ? AND ${PUBLIC_TALK_WHERE}`,
    photoId,
  )) ?? null;
}

/** The candidate a talk belongs to, or null when the talk does not exist. */
export async function talkCandidateId(talkId: number): Promise<number | null> {
  if (!Number.isInteger(talkId) || talkId <= 0 || talkId > 2147483647) return null;
  return (await get<{ candidate_id: number }>('SELECT candidate_id FROM talks WHERE id = ?', talkId))?.candidate_id ?? null;
}

/** What the photo route may serve: a public photo to anyone; to a signed-in coach, any stage photo (the coach checks them before publishing). */
export async function viewablePhoto(photoId: number, coach: boolean): Promise<{ photo: TalkPhoto; isPublic: boolean } | null> {
  const pub = await publicPhoto(photoId);
  if (pub) return { photo: pub, isPublic: true };
  if (!coach || !Number.isInteger(photoId) || photoId <= 0) return null;
  const photo = await get<TalkPhoto>('SELECT * FROM talk_photos WHERE id = ?', photoId);
  return photo ? { photo, isPublic: false } : null;
}
