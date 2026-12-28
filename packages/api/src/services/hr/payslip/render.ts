/** Draws payslip views as A4 pages with pdfkit: one page per view (one payslip, or a whole month). */
import PDFDocument from 'pdfkit';
import { registerPdfFonts, type PdfDoc } from '../../pdf/fonts';
import type { PayslipLine, PayslipView } from './view';

const MARGIN = 50;
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const WIDTH = PAGE_W - 2 * MARGIN;
const HEADER_LABEL_W = 110;
const LABEL_W = 300;
const GRAY = '#6b7280';
const RULE = '#d1d5db';

type Fonts = { regular: string; bold: string };

export async function renderPayslips(views: PayslipView[], opts: { compress?: boolean } = {}): Promise<Buffer> {
  if (views.length === 0) throw new Error('no_pages');
  const doc = new PDFDocument({ size: 'A4', margin: MARGIN, compress: opts.compress ?? true, autoFirstPage: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const fonts = registerPdfFonts(doc);
  views.forEach((v, i) => {
    if (i > 0) doc.addPage();
    drawPage(doc, v, fonts, views.length > 1 ? `${i + 1} / ${views.length}` : null);
  });
  doc.end();
  return done;
}

function rule(doc: PdfDoc, y: number) {
  doc.moveTo(MARGIN, y).lineTo(PAGE_W - MARGIN, y).lineWidth(0.5).strokeColor(RULE).stroke();
}

/** One line of text that never wraps: pdfkit cuts it with an ellipsis only when a height is given. */
function oneLine(doc: PdfDoc, text: string, x: number, y: number, width: number, size: number, align: 'left' | 'right' = 'left') {
  doc.text(text, x, y, { width, height: size + 2, ellipsis: true, lineBreak: false, align });
}

/**
 * A body line: label left, value right. A value wider than its column (a partial payout status)
 * goes on its own full-width line below, so it never runs into the next line.
 */
function row(doc: PdfDoc, l: PayslipLine, y: number, fonts: Fonts, size = 10): number {
  const x = MARGIN + (l.indent ? 16 : 0);
  doc.font(l.bold ? fonts.bold : fonts.regular).fontSize(size).fillColor(l.indent ? GRAY : '#000');
  oneLine(doc, l.label, x, y, LABEL_W - (x - MARGIN), size);
  if (!l.value) return y + size + 8;
  const valueW = WIDTH - LABEL_W;
  if (doc.widthOfString(l.value) <= valueW) {
    oneLine(doc, l.value, MARGIN + LABEL_W, y, valueW, size, 'right');
    return y + size + 8;
  }
  const below = y + size + 4;
  const h = doc.heightOfString(l.value, { width: WIDTH });
  doc.text(l.value, MARGIN, below, { width: WIDTH, align: 'right' });
  return below + h + 8;
}

function drawPage(doc: PdfDoc, v: PayslipView, fonts: Fonts, pageNo: string | null) {
  let y = MARGIN;
  doc.font(fonts.bold).fontSize(18).fillColor('#000');
  oneLine(doc, v.title, MARGIN, y, WIDTH, 18);
  y += 34;

  // Header values (legal names can be long) wrap and push the next line down; they are never cut.
  for (const h of v.header) {
    doc.font(fonts.regular).fontSize(9).fillColor(GRAY);
    oneLine(doc, h.label, MARGIN, y, HEADER_LABEL_W - 4, 9);
    const w = WIDTH - HEADER_LABEL_W;
    const height = doc.heightOfString(h.value || ' ', { width: w });
    doc.fillColor('#000').text(h.value, MARGIN + HEADER_LABEL_W, y, { width: w });
    y += Math.max(15, height + 4);
  }
  y += 8;
  rule(doc, y);
  y += 12;

  for (const l of v.body) {
    if (l.label === 'Do wypłaty') {
      rule(doc, y - 4);
      y += 4;
      y = row(doc, l, y, fonts, 12);
      continue;
    }
    y = row(doc, l, y, fonts);
  }

  if (v.employerCost) {
    y += 16;
    rule(doc, y);
    y += 12;
    for (const l of v.employerCost) y = row(doc, l, y, fonts);
  }

  const footerY = PAGE_H - MARGIN - 20;
  doc.font(fonts.regular).fontSize(8).fillColor(GRAY);
  oneLine(doc, v.footer, MARGIN, footerY, WIDTH - 60, 8);
  if (pageNo) oneLine(doc, pageNo, PAGE_W - MARGIN - 60, footerY, 60, 8, 'right');
}
