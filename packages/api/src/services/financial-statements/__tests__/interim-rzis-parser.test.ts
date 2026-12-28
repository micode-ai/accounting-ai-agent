import { parseInterimRzis } from '../interim-rzis-parser';
import { StatementParseError, StatementLine } from '../statement.types';
import { buildInterimXlsx, DEFAULT_ROWS, FixtureRow } from './xlsx-fixture';

function withRows(overrides: Record<string, FixtureRow[1]>): FixtureRow[] {
  return DEFAULT_ROWS.map(([l, v]) => [l, l.trim().startsWith('F.') && 'F' in overrides ? overrides.F : v] as FixtureRow);
}

function child(root: StatementLine, code: string): StatementLine {
  return root.children!.find((c) => c.code === code)!;
}

async function expectCode(buffer: Buffer, code: string) {
  await expect(parseInterimRzis(buffer)).rejects.toMatchObject({ name: 'StatementParseError', code });
}

describe('parseInterimRzis', () => {
  it('parses the default wFirma layout', async () => {
    const r = await parseInterimRzis(await buildInterimXlsx());
    expect(r.header.periodFrom).toBe('2026-01-01');
    expect(r.header.periodTo).toBe('2026-12-12');
    expect(r.header.previousPeriod).toEqual({ from: '2025-01-01', to: '2025-12-12' });
    expect(r.header).toMatchObject({
      variant: 'mikro', rzisForm: null, unitMultiplier: 1, schemaVersion: 'wfirma-xlsx',
      companyName: null, nip: null, krs: null,
    });
    expect(r.metrics.revenue).toBe(100000);
    expect(r.metrics.netResult).toBe(18800);
    expect(r.previousYearMetrics.netResult).toBe(9400);
    expect(r.metrics.totalAssets).toBeNull();
    expect(r.balanceSheet).toBeNull();
    expect(r.attachments).toEqual([]);
    expect(r.warnings).toEqual([]);
    const root = r.incomeStatement!;
    expect(root.code).toBe('RZiS');
    expect(root.children!.map((c) => c.code)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    expect(child(root, 'A').children!.map((c) => c.code)).toEqual(['A_1']);
    expect(child(root, 'B').children!.map((c) => c.code)).toEqual(['B_I', 'B_II', 'B_III', 'B_IV']);
    expect(child(root, 'B').label).toBe('B. Koszty podstawowej działalności operacyjnej');
    expect(child(root, 'B').previous).toBe(40000);
  });

  it('tells C_1 and D_1 apart by position', async () => {
    const rows = DEFAULT_ROWS.map(([l, v], i) => [l, i === 8 ? 11 : i === 10 ? 22 : v] as FixtureRow);
    const root = (await parseInterimRzis(await buildInterimXlsx({ rows }))).incomeStatement!;
    expect(child(root, 'C').children).toEqual([expect.objectContaining({ code: 'C_1', current: 11 })]);
    expect(child(root, 'D').children).toEqual([expect.objectContaining({ code: 'D_1', current: 22 })]);
  });

  it('strips label indentation', async () => {
    const label = '  III. Wynagrodzenia, ubezpieczenia społeczne i inne świadczenia';
    expect(DEFAULT_ROWS.some(([l]) => l === label)).toBe(true);
    const root = (await parseInterimRzis(await buildInterimXlsx())).incomeStatement!;
    expect(child(child(root, 'B'), 'B_III')).toMatchObject({ current: 70000, label: 'III. Wynagrodzenia, ubezpieczenia społeczne i inne świadczenia' });
  });

  it('warns result_mismatch when F differs from A-B+C-D-E by more than 1 zl', async () => {
    const bad = await parseInterimRzis(await buildInterimXlsx({ rows: withRows({ F: 18802 }) }));
    expect(bad.warnings).toContain('result_mismatch');
    const ok = await parseInterimRzis(await buildInterimXlsx({ rows: withRows({ F: 18800.5 }) }));
    expect(ok.warnings).not.toContain('result_mismatch');
  });

  it('empty or non-numeric value cell becomes null', async () => {
    const rows = DEFAULT_ROWS.map(([l, v]) => {
      const t = l.trim();
      if (t.startsWith('- zmiana')) return [l, null] as FixtureRow;
      if (t.startsWith('II.')) return [l, '1 234,56'] as FixtureRow;
      if (t.startsWith('IV.')) return [l, 'abc'] as FixtureRow;
      if (t.startsWith('I.')) return [l, { formula: 'SUM(1,4)', result: 5 }] as FixtureRow;
      return [l, v] as FixtureRow;
    });
    const root = (await parseInterimRzis(await buildInterimXlsx({ rows }))).incomeStatement!;
    expect(child(child(root, 'A'), 'A_1').current).toBeNull();
    const b = child(root, 'B');
    expect(child(b, 'B_II').current).toBe(1234.56);
    expect(child(b, 'B_IV').current).toBeNull();
    expect(child(b, 'B_I').current).toBe(5);
  });

  it('previous column optional', async () => {
    const r = await parseInterimRzis(await buildInterimXlsx({ previous: null }));
    expect(r.header.previousPeriod).toBeNull();
    expect(r.previousYearMetrics.netResult).toBeNull();
    expect(r.metrics.netResult).toBe(18800);
  });

  it('missing current period header -> missing_period', async () => {
    await expectCode(await buildInterimXlsx({ current: ['2026-13-45', '2026-12-12'] }), 'missing_period');
    await expectCode(await buildInterimXlsx({ current: ['2026-12-12', '2026-01-01'] }), 'missing_period');
  });

  it('no A. or F. row -> unsupported_format', async () => {
    await expectCode(await buildInterimXlsx({ rows: [['B. Koszty', 1], ['E. Podatek', 1]] }), 'unsupported_format');
  });

  it('mala/inna layout -> unsupported_format', async () => {
    await expectCode(await buildInterimXlsx({ rows: [...DEFAULT_ROWS, ['V. Podatki i opłaty', 1]] }), 'unsupported_format');
    await expectCode(await buildInterimXlsx({ rows: [...DEFAULT_ROWS, ['G. Przychody finansowe', 1]] }), 'unsupported_format');
  });

  it('not an xlsx -> invalid_xml', async () => {
    await expectCode(Buffer.from('definitely not a zip file'), 'invalid_xml');
    await expectCode(Buffer.from('<?xml version="1.0"?><Jednostka/>'), 'invalid_xml');
    expect(new StatementParseError('invalid_xml')).toBeInstanceOf(Error);
  });

  it('more than 200 rows -> unsupported_format', async () => {
    const rows: FixtureRow[] = [...DEFAULT_ROWS];
    for (let i = 0; i < 200; i++) rows.push([`  extra ${i}`, 1]);
    await expectCode(await buildInterimXlsx({ rows }), 'unsupported_format');
  });
});
