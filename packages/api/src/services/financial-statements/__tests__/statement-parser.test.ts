import { readFileSync } from 'fs';
import { join } from 'path';
import { normalizeNip, parseStatement } from '../statement-parser';
import { StatementParseError } from '../statement.types';

const read = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = await promise.then(
    () => null,
    (e) => e
  );
  expect(err).toBeInstanceOf(StatementParseError);
  expect((err as StatementParseError).code).toBe(code);
}

describe('parseStatement', () => {
  test('parses old MF schema (2024)', async () => {
    const p = await parseStatement(read('mikro-2024-old.xml'));
    expect(p.header).toMatchObject({
      periodFrom: '2024-05-29',
      periodTo: '2024-12-31',
      variant: 'mikro',
      rzisForm: null,
      unitMultiplier: 1,
      schemaVersion: '1-3',
      nip: '1234563218',
      krs: '0000000000',
      companyName: 'Przykładowa Sp. z o.o.',
    });
    expect(p.metrics).toEqual({
      revenue: 119433.5,
      operatingResult: null,
      grossResult: null,
      netResult: 12114.3,
      totalAssets: 23475.93,
      equity: 17114.3,
    });
    expect(p.warnings).toEqual([]);
  });

  test('parses new CRD schema with Dokument wrapper (2025)', async () => {
    const p = await parseStatement(read('mikro-2025-new.xml'));
    expect(p.header).toMatchObject({ periodFrom: '2025-01-01', periodTo: '2025-12-31', schemaVersion: '1-0E' });
    expect(p.metrics).toMatchObject({ revenue: 195068.28, netResult: -1831.57, totalAssets: 20587.49, equity: 14356.89 });
    expect(p.previousYearMetrics).toMatchObject({ revenue: 119433.5, netResult: 11188.46, equity: 16188.46 });
  });

  test('builds line tree', async () => {
    const p = await parseStatement(read('mikro-2025-new.xml'));
    const b = p.incomeStatement!.children!.find((l) => l.code === 'B')!;
    expect(b.children!.map((c) => c.code)).toEqual(['B_I', 'B_II', 'B_III', 'B_IV']);
    expect(b.children![2]).toMatchObject({ current: 181114.32, previous: 89419.78 });
    expect(p.balanceSheet!.assets.code).toBe('Aktywa');
    expect(p.balanceSheet!.assets.label).toBe('Aktywa razem');
  });

  test('drops embedded attachments, keeps names', async () => {
    const p = await parseStatement(read('mikro-2025-new.xml'));
    expect(JSON.stringify(p)).not.toContain('UEsDBA==');
    expect(p.attachments).toEqual(['INFORMACJE.docx']);
  });

  test('WTysiacach multiplies amounts by 1000', async () => {
    const xml = read('mikro-2024-old.xml').replace('SprFinJednostkaMikroWZlotych', 'SprFinJednostkaMikroWTysiacach');
    const p = await parseStatement(xml);
    expect(p.header.unitMultiplier).toBe(1000);
    expect(p.metrics.totalAssets).toBe(23475930);
    expect(p.metrics.netResult).toBe(12114300);
  });

  test('balance_mismatch warning when Aktywa != Pasywa', async () => {
    const xml = read('mikro-2025-new.xml').replace(
      /(<jmi:Pasywa>\s*<dtsf:KwotaA>)20587\.49/,
      '$120000.00'
    );
    const p = await parseStatement(xml);
    expect(p.warnings).toContain('balance_mismatch');
  });

  test('parses file with BOM and CRLF', async () => {
    const xml = '\uFEFF' + read('mikro-2024-old.xml').replace(/\r?\n/g, '\r\n');
    const p = await parseStatement(xml);
    expect(p.metrics.netResult).toBe(12114.3);
  });

  test('rejects non-statement xml', async () => {
    await expectCode(parseStatement('<JPK><Naglowek/></JPK>'), 'unsupported_format');
  });

  test('rejects doctype', async () => {
    await expectCode(
      parseStatement('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>'),
      'invalid_xml'
    );
  });

  test('unwraps XAdES enveloping signature', async () => {
    const inner = read('mikro-2025-new.xml').replace(/^<\?xml[^>]*\?>\s*/, '');
    const xml = `<?xml version="1.0"?><ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:Object>${inner}</ds:Object></ds:Signature>`;
    const p = await parseStatement(xml);
    expect(p.metrics).toMatchObject({ revenue: 195068.28, netResult: -1831.57 });
  });

  test('ignores enveloped signature child', async () => {
    const sig =
      '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:SignedInfo/><ds:SignatureValue>abc</ds:SignatureValue></ds:Signature>';
    const xml = read('mikro-2025-new.xml').replace('</tns:JednostkaMikro>', `${sig}</tns:JednostkaMikro>`);
    const p = await parseStatement(xml);
    expect(p.metrics).toMatchObject({ revenue: 195068.28, netResult: -1831.57 });
  });

  test('rejects garbage', async () => {
    await expectCode(parseStatement('not xml'), 'invalid_xml');
  });

  test('non-mikro variant is rejected with unsupported_format carrying the variant', async () => {
    const err = await parseStatement('<JednostkaMala><Naglowek/></JednostkaMala>').then(
      () => null,
      (e) => e
    );
    expect(err).toBeInstanceOf(StatementParseError);
    expect(err.code).toBe('unsupported_format');
    expect(err.variant).toBe('mala');
    const inna = await parseStatement('<JednostkaInna><Naglowek/></JednostkaInna>').catch((e) => e);
    expect(inna.variant).toBe('inna');
  });

  test.each([
    ['not a date', 'abc'],
    ['wrong format', '2024/12/31'],
    ['impossible date', '2024-02-31'],
  ])('invalid OkresDo (%s) -> missing_period', async (_n, value) => {
    const xml = read('mikro-2024-old.xml').replace(/(<ns1:OkresDo>)[^<]*(<\/ns1:OkresDo>)/, `$1${value}$2`);
    await expectCode(parseStatement(xml), 'missing_period');
  });

  test('periodFrom after periodTo -> missing_period', async () => {
    const xml = read('mikro-2024-old.xml').replace(/(<ns1:OkresOd>)[^<]*(<\/ns1:OkresOd>)/, '$12025-06-01$2');
    await expectCode(parseStatement(xml), 'missing_period');
  });

  test('missing OkresDo -> missing_period', async () => {
    const xml = read('mikro-2024-old.xml').replace(/<ns1:OkresDo>[^<]*<\/ns1:OkresDo>/, '');
    await expectCode(parseStatement(xml), 'missing_period');
  });
});

describe('normalizeNip', () => {
  test('strips non-digits', () => {
    expect(normalizeNip('583-351-01-47')).toBe('5833510147');
    expect(normalizeNip(null)).toBe('');
  });
});
