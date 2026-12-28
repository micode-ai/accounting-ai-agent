import JSZip from 'jszip';
import { assertSafeXlsx, MAX_XLSX_ENTRIES, MAX_XLSX_UNCOMPRESSED_BYTES } from '../xlsx-guard';
import { parseInterimRzis } from '../interim-rzis-parser';
import { buildInterimXlsx } from './xlsx-fixture';

const BIG = 30 * 1024 * 1024;

/** ~30 MB of repeated sheet XML, deflated to a few tens of KB. */
async function bombZip(): Promise<Buffer> {
  const row = '<row><c t="inlineStr"><is><t>AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA</t></is></c></row>';
  const body = Buffer.alloc(BIG, row);
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('xl/worksheets/sheet1.xml', body);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

/** Shrinks the declared uncompressed size of large entries (local header and central directory). */
function lieAboutSizes(buf: Buffer, size: number): Buffer {
  const out = Buffer.from(buf);
  for (let i = 0; i + 4 <= out.length; i++) {
    const sig = out.readUInt32LE(i);
    const at = sig === 0x04034b50 ? i + 22 : sig === 0x02014b50 ? i + 24 : -1;
    if (at >= 0 && out.readUInt32LE(at) > size) out.writeUInt32LE(size, at);
  }
  return out;
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'StatementParseError', code });
}

describe('assertSafeXlsx', () => {
  let bomb: Buffer;
  beforeAll(async () => {
    bomb = await bombZip();
  }, 60_000);

  it('accepts a normal workbook, which still parses', async () => {
    const file = await buildInterimXlsx();
    await expect(assertSafeXlsx(file)).resolves.toBeUndefined();
    expect((await parseInterimRzis(file)).metrics.netResult).toBe(18800);
  });

  it('rejects a high-ratio archive by its declared size', async () => {
    expect(bomb.length).toBeLessThan(1024 * 1024);
    await expectCode(assertSafeXlsx(bomb), 'unsupported_format');
  });

  it('rejects a high-ratio archive whose declared sizes lie, by bounding actual inflation', async () => {
    const liar = lieAboutSizes(bomb, 1000);
    const started = Date.now();
    await expectCode(assertSafeXlsx(liar), 'unsupported_format');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('the parser rejects the bomb before exceljs inflates it', async () => {
    await expectCode(parseInterimRzis(lieAboutSizes(bomb, 1000)), 'unsupported_format');
  });

  it(`rejects more than ${MAX_XLSX_ENTRIES} entries`, async () => {
    const zip = new JSZip();
    for (let i = 0; i <= MAX_XLSX_ENTRIES; i++) zip.file(`f${i}.xml`, '<a/>');
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    await expectCode(assertSafeXlsx(buf), 'unsupported_format');
  });

  it('non-zip input stays invalid_xml', async () => {
    await expectCode(assertSafeXlsx(Buffer.from('definitely not a zip file')), 'invalid_xml');
  });

  it('caps are 100 entries and 20 MB', () => {
    expect(MAX_XLSX_ENTRIES).toBe(100);
    expect(MAX_XLSX_UNCOMPRESSED_BYTES).toBe(20 * 1024 * 1024);
  });
});
