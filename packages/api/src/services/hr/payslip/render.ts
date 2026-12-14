/** Draws payslip views as A4 pages with pdfkit: one page per view (one payslip, or a whole month). */
import PDFDocument from 'pdfkit';
import { registerPdfFonts } from '../../pdf/fonts';
import type { PayslipLine, PayslipView } from './view';

const MARGIN = 50;
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const WIDTH = PAGE_W - 2 * MARGIN;
const LABEL_W = 300;
const GRAY = '#6b7280';
const RULE = '#d1d5db';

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

function rule(doc: PDFKit.PDFDocument, y: number) {
  doc.moveTo(MARGIN, y).lineTo(PAGE_W - MARGIN, y).lineWidth(0.5).strokeColor(RULE).stroke();
}

/** One line: label left, value right-aligned; cut with an ellipsis instead of flowing to a new page. */
function row(doc: PDFKit.PDFDocument, l: PayslipLine, y: number, fonts: { regular: string; bold: string }, size = 10): number {
  const x = MARGIN + (l.indent ? 16 : 0);
  doc.font(l.bold ? fonts.bold : fonts.regular).fontSize(size).fillColor(l.indent ? GRAY : '#000');
  doc.text(l.label, x, y, { width: LABEL_W - (x - MARGIN), lineBreak: false, ellipsis: true });
  if (l.value) {
    doc.text(l.value, MARGIN + LABEL_W, y, { width: WIDTH - LABEL_W, align: 'right', lineBreak: false, ellipsis: true });
  }
  return y + size + 8;
}

function drawPage(doc: PDFKit.PDFDocument, v: PayslipView, fonts: { regular: string; bold: string }, pageNo: string | null) {
  let y = MARGIN;
  doc.font(fonts.bold).fontSize(18).fillColor('#000').text(v.title, MARGIN, y, { width: WIDTH, lineBreak: false, ellipsis: true });
  y += 34;

  for (const h of v.header) {
    doc.font(fonts.regular).fontSize(9).fillColor(GRAY).text(h.label, MARGIN, y, { width: 110, lineBreak: false });
    doc.fillColor('#000').text(h.value, MARGIN + 110, y, { width: WIDTH - 110, lineBreak: false, ellipsis: true });
    y += 15;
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
  doc.font(fonts.regular).fontSize(8).fillColor(GRAY)
    .text(v.footer, MARGIN, footerY, { width: WIDTH - 60, lineBreak: false, ellipsis: true });
  if (pageNo) doc.text(pageNo, PAGE_W - MARGIN - 60, footerY, { width: 60, align: 'right', lineBreak: false });
}
