/**
 * Font lookup for pdfkit documents with Polish letters (ą, ę, ł, ż...). The built-in Helvetica cannot
 * render them, so a TTF is registered when one is found: bundled fonts first (packages/api/fonts),
 * then system fonts. The prod image (node:20-alpine) installs `font-dejavu` into /usr/share/fonts/dejavu.
 */
import path from 'path';
import { existsSync } from 'fs';
import type PDFDocument from 'pdfkit';
import { logger } from '../../utils/logger';

export type PdfDoc = InstanceType<typeof PDFDocument>;

// packages/api/fonts — the same depth from src/services/pdf and dist/services/pdf.
const FONTS_DIR = path.resolve(__dirname, '..', '..', '..', 'fonts');

export const PDF_FONT_CANDIDATES = {
  regular: [
    path.join(FONTS_DIR, 'Font-Regular.ttf'),
    path.join(FONTS_DIR, 'Roboto-Regular.ttf'),
    path.join(FONTS_DIR, 'DejaVuSans.ttf'),
    'C:\\Windows\\Fonts\\arial.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
  ],
  bold: [
    path.join(FONTS_DIR, 'Font-Bold.ttf'),
    path.join(FONTS_DIR, 'Roboto-Bold.ttf'),
    path.join(FONTS_DIR, 'DejaVuSans-Bold.ttf'),
    'C:\\Windows\\Fonts\\arialbd.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
  ],
};

function resolveFont(candidates: string[]): string | null {
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export const PDF_FONT_PATHS = {
  regular: resolveFont(PDF_FONT_CANDIDATES.regular),
  bold: resolveFont(PDF_FONT_CANDIDATES.bold),
};

if (!PDF_FONT_PATHS.regular || !PDF_FONT_PATHS.bold) {
  // Helvetica has no ł/ą/ę: PDFs would show broken Polish letters. The API image installs font-dejavu.
  logger.warn('PDF fonts: no TTF found, falling back to Helvetica (Polish letters will not render)');
}

/** Font names to pass to doc.font(): the registered TTF, or Helvetica when no TTF was found. */
export const PDF_FONTS = {
  regular: PDF_FONT_PATHS.regular ? 'FontRegular' : 'Helvetica',
  bold: PDF_FONT_PATHS.bold ? 'FontBold' : 'Helvetica-Bold',
};

/** Registers the found TTFs on a document and returns the font names to use. */
export function registerPdfFonts(doc: PdfDoc): { regular: string; bold: string } {
  if (PDF_FONT_PATHS.regular) doc.registerFont('FontRegular', PDF_FONT_PATHS.regular);
  if (PDF_FONT_PATHS.bold) doc.registerFont('FontBold', PDF_FONT_PATHS.bold);
  return PDF_FONTS;
}
