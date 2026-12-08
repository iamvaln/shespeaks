// Builds public/og/shespeaks.jpg and public/og/shespeaks-en.jpg, the site's default share image in French and in English (1200 × 630):
// what LinkedIn or WhatsApp show for a page that has no image of its own (the home page, the lists, an article without any image).
//
//   NODE_PATH=<a node_modules holding playwright> node scripts/og-image.mjs
//
// Drawn as a page in Chromium (Playwright, with its browser installed), so the tagline is set in Archivo from Google Fonts exactly as
// on the home page: sharp's text rendering cannot load a font that is not installed on the machine. The images are committed: this
// script only runs again when they have to change.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright'); // not a dependency of the site: found through NODE_PATH
const sharp = require('sharp');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// one image per language: a page is shared with the one of its language
const VERSIONS = [
  { file: 'public/og/shespeaks.jpg', lang: 'fr', words: 'Prends la parole sur les', accent: 'scènes de la tech.' },
  { file: 'public/og/shespeaks-en.jpg', lang: 'en', words: 'Take the floor on', accent: 'tech stages.' },
];
const W = 1200;
const H = 630;
const logo = fs.readFileSync(path.join(ROOT, 'public/brand/shespeaks-logo-nuit.svg')).toString('base64');

const html = (v) => `<!DOCTYPE html><html lang="${v.lang}"><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,100..900&display=block">
<style>
  html, body { margin: 0; }
  body { width: ${W}px; height: ${H}px; overflow: hidden; position: relative; background: #111528; font-family: 'Archivo', sans-serif; -webkit-font-smoothing: antialiased; }
  .logo { position: absolute; left: 84px; top: 64px; width: 400px; }
  h1 { position: absolute; left: 96px; top: 292px; margin: 0; max-width: 940px; font-weight: 800; font-stretch: 100%; font-size: 76px; line-height: 1.05; letter-spacing: -0.03em; color: #F7F3EC; }
  h1 span { display: block; color: #F5A524; } /* the accent on its own line, never split */
  .url { position: absolute; left: 96px; bottom: 58px; margin: 0; font-weight: 500; font-size: 26px; color: #9AA0B8; }
  .pill { position: absolute; right: -90px; bottom: -26px; width: 420px; height: 96px; border-radius: 48px; background: #F5A524; }
</style></head><body>
  <img class="logo" src="data:image/svg+xml;base64,${logo}" alt="">
  <h1>${v.words} <span>${v.accent}</span></h1>
  <p class="url">shespeaks.techiesconnect.org</p>
  <div class="pill"></div>
</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  for (const v of VERSIONS) {
    await page.setContent(html(v), { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    if (!(await page.evaluate(() => document.fonts.check("800 76px 'Archivo'")))) throw new Error('Archivo did not load: the image would be set in another font');
    const out = path.join(ROOT, v.file);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await sharp(await page.screenshot({ type: 'png' })).jpeg({ quality: 88, mozjpeg: true }).toFile(out);
    console.log(`${v.file}: ${W} × ${H}, ${fs.statSync(out).size} bytes`);
  }
} finally {
  await browser.close();
}
