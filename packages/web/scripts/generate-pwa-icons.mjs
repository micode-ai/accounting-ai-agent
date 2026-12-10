// One-off generator: node scripts/generate-pwa-icons.mjs
// Renders only the circular "E" emblem of public/logo.svg (no wordmark / circuit lines)
// into square PNG icons on a white background for the PWA manifest and Apple meta.
import sharp from 'sharp';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, '..', 'public');
const outDir = path.join(publicDir, 'icons');

// logo.svg layout: line 1 = <svg>, 2 = wordmark box, 3-5 = E bars, 6-9 = concentric arcs,
// everything after is the wordmark text and circuit lines. Keep only the emblem.
const lines = (await readFile(path.join(publicDir, 'logo.svg'), 'utf8')).split(/\r?\n/);
const emblemSvg = [lines[0], ...lines.slice(2, 9), '</svg>'].join('\n');

// Render large, trim transparent margins to the emblem's own bounds.
const emblem = await sharp(Buffer.from(emblemSvg), { density: 600 })
  .png()
  .trim()
  .toBuffer();

async function icon(size, fill, file) {
  const box = Math.round(size * fill);
  const logo = await sharp(emblem)
    .resize(box, box, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png()
    .toBuffer();
  await sharp({
    create: { width: size, height: size, channels: 3, background: '#ffffff' },
  })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(path.join(outDir, file));
}

await mkdir(outDir, { recursive: true });
await icon(192, 0.8, 'icon-192.png');
await icon(512, 0.8, 'icon-512.png');
await icon(512, 0.6, 'icon-maskable-512.png'); // inside the maskable safe zone
await icon(180, 0.8, 'apple-touch-icon.png');
console.log('PWA icons written to', outDir);
