// One-off generator: node scripts/generate-pwa-icons.mjs
// Renders public/logo.svg into the PNG icons used by the PWA manifest and Apple meta.
import sharp from 'sharp';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, '..', 'public');
const outDir = path.join(publicDir, 'icons');
const BRAND = '#2563eb';

const svg = await readFile(path.join(publicDir, 'logo.svg'));
await mkdir(outDir, { recursive: true });

// Logo on a white tile (purpose "any" / apple-touch must be opaque on iOS).
async function plain(size, file) {
  const logo = await sharp(svg, { density: 300 })
    .resize(Math.round(size * 0.9), Math.round(size * 0.9), {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
  await sharp({
    create: { width: size, height: size, channels: 4, background: '#ffffff' },
  })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(path.join(outDir, file));
}

// Maskable: logo at ~70% on the brand background (inside the safe zone).
async function maskable(size, file) {
  const logo = await sharp(svg, { density: 300 })
    .resize(Math.round(size * 0.7), Math.round(size * 0.7), {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
  await sharp({
    create: { width: size, height: size, channels: 4, background: BRAND },
  })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(path.join(outDir, file));
}

await plain(192, 'icon-192.png');
await plain(512, 'icon-512.png');
await maskable(512, 'icon-maskable-512.png');
await plain(180, 'apple-touch-icon.png');
console.log('PWA icons written to', outDir);
