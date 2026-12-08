// What every photo shown on the public site goes through (stage photos of talks, images of articles): re-encoded, upright, light, and
// without the metadata a phone writes in (the place it was taken).
import sharp from 'sharp';
/** Longest side of a stored photo: sharp on a phone or a laptop, light enough for mobile data. */
export const MAX_SIDE = 1600;
/** Largest image decoded (a 50 Mpx phone photo fits): a light file can hide a huge image, and the app has 512 Mo of memory. */
export const MAX_INPUT_PIXELS = 60_000_000;

/**
 * What is stored and served: re-encoded as JPEG, turned upright, at most MAX_SIDE px, and without any metadata (a phone photo carries
 * the place it was taken). Null when the bytes are not a readable image.
 */
export async function forPublic(data: Buffer): Promise<{ data: Buffer; width: number; height: number } | null> {
  try {
    const { data: out, info } = await sharp(data, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    return { data: out, width: info.width, height: info.height };
  } catch {
    return null;
  }
}
