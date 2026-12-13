// Images of an article: numbered in it (the body places them with « [image N] », a number never reused), one of them the cover if the
// coach picks one, each with a caption in both languages. Stored under articles/<article id>/ in the uploads storage (backed up with the
// rest), through the same processing as stage photos. Public only while their article is published.
import crypto from 'node:crypto';
import { all, get, insert, run, tx } from './db.ts';
import { MAX_BYTES, sniff, type PhotoError } from './photos.ts';
import { putObject, removeObject } from './storage.ts';
import { forPublic } from './image.ts';

export const MAX_ARTICLE_PHOTOS = 30;

export interface ArticlePhoto {
  id: number; article_id: number; num: number; filename: string; mime: string; size: number;
  width: number | null; height: number | null; is_cover: number; caption_fr: string | null; caption_en: string | null;
}

export async function addArticlePhoto(articleId: number, data: Buffer): Promise<{ id?: number; num?: number; error?: PhotoError }> {
  if (data.length === 0) return { error: 'empty' };
  if (data.length > MAX_BYTES) return { error: 'too_big' };
  if (!sniff(data)) return { error: 'bad_type' };
  const n = (await get<{ n: number }>('SELECT COUNT(*)::int AS n FROM article_photos WHERE article_id = ?', articleId))!.n;
  if (n >= MAX_ARTICLE_PHOTOS) return { error: 'too_many' };
  const img = await forPublic(data);
  if (!img) return { error: 'bad_type' };
  const filename = `articles/${articleId}/${crypto.randomUUID()}.jpg`;
  await putObject(filename, img.data, 'image/jpeg');
  try {
    return await tx(async () => {
      // the article's counter, not MAX(num) + 1: deleting the last image must not hand its number to the next one while the text may
      // still place it. The row lock also keeps two images sent at once from taking the same number.
      const taken = await get<{ n: number }>('UPDATE articles SET next_photo_num = next_photo_num + 1 WHERE id = ? RETURNING next_photo_num - 1 AS n', articleId);
      if (!taken) throw new Error(`article ${articleId} not found`);
      const num = taken.n;
      const id = await insert(
        'INSERT INTO article_photos (article_id, num, filename, mime, size, width, height) VALUES (?, ?, ?, ?, ?, ?, ?)',
        articleId, num, filename, 'image/jpeg', img.data.length, img.width, img.height,
      );
      return { id, num };
    });
  } catch (e) {
    await removeObject(filename).catch(() => {}); // not recorded (article deleted meanwhile): nothing would ever serve the file
    throw e;
  }
}

/** Makes one of its images the article's cover, or none (null). An image of another article is ignored. */
export async function setCover(articleId: number, photoId: number | null): Promise<void> {
  await tx(async () => {
    await run('UPDATE article_photos SET is_cover = 0 WHERE article_id = ? AND is_cover = 1', articleId);
    if (photoId) await run('UPDATE article_photos SET is_cover = 1 WHERE id = ? AND article_id = ?', photoId, articleId);
  });
}

export async function setCaptions(articleId: number, photoId: number, fr: string, en: string): Promise<void> {
  const v = (s: string) => s.trim() || null;
  await run('UPDATE article_photos SET caption_fr = ?, caption_en = ? WHERE id = ? AND article_id = ?', v(fr), v(en), photoId, articleId);
}

export async function deleteArticlePhoto(articleId: number, photoId: number): Promise<void> {
  const p = await get<ArticlePhoto>('SELECT * FROM article_photos WHERE id = ? AND article_id = ?', photoId, articleId);
  if (!p) return;
  await run('DELETE FROM article_photos WHERE id = ?', photoId);
  await removeObject(p.filename);
}

export const articlePhotos = (articleId: number): Promise<ArticlePhoto[]> =>
  all<ArticlePhoto>('SELECT * FROM article_photos WHERE article_id = ? ORDER BY num', articleId);

export async function articlePhotoFiles(articleId: number): Promise<string[]> {
  return (await all<{ filename: string }>('SELECT filename FROM article_photos WHERE article_id = ? ORDER BY num', articleId)).map((r) => r.filename);
}

/** What the image route may serve: an image of a published article to anyone; any article image to a signed-in coach (their preview). */
export async function viewableArticlePhoto(photoId: number, coach: boolean): Promise<{ photo: ArticlePhoto; isPublic: boolean } | null> {
  if (!Number.isInteger(photoId) || photoId <= 0) return null;
  const row = await get<ArticlePhoto & { published: number }>(
    'SELECT p.*, a.published FROM article_photos p JOIN articles a ON a.id = p.article_id WHERE p.id = ?', photoId,
  );
  if (!row) return null;
  const { published, ...photo } = row;
  if (published) return { photo, isPublic: true };
  return coach ? { photo, isPublic: false } : null;
}
