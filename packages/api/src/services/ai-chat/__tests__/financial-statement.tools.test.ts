import fs from 'fs';
import path from 'path';
import { createFinancialStatementTools, FINANCIAL_STATEMENT_TOOL_NAMES } from '../tools/financial-statement.tools';
import { parseStatement } from '../../financial-statements/statement-parser';
import { parseInterimRzis } from '../../financial-statements/interim-rzis-parser';
import { buildInterimXlsx } from '../../financial-statements/__tests__/xlsx-fixture';
import { getFinancialStatementTranslations } from '../../../i18n';
import type { StatementSummary } from '../../financial-statements/financial-statement.service';

const xml = fs.readFileSync(path.join(__dirname, '../../financial-statements/__tests__/fixtures/mikro-2025-new.xml'), 'utf8');

const norm = (s: unknown) => String(s).replace(/[\u00a0\u202f]/g, ' ');

const summary = (parsed: Awaited<ReturnType<typeof parseStatement>>, over: Partial<StatementSummary> = {}): StatementSummary => ({
  id: 's1',
  kind: 'annual',
  periodFrom: parsed.header.periodFrom,
  periodTo: parsed.header.periodTo,
  fiscalYear: 2025,
  variant: parsed.header.variant,
  companyName: 'Acme Sp. z o.o.',
  nip: '1234567890',
  metrics: parsed.metrics,
  warnings: [],
  replaced: false,
  ...over,
});

let svc: { list: jest.Mock; getByYear: jest.Mock; compare: jest.Mock; getLatestInterim: jest.Mock };
let parsed: Awaited<ReturnType<typeof parseStatement>>;
let interimDec: Awaited<ReturnType<typeof parseInterimRzis>>;
let interimNov: Awaited<ReturnType<typeof parseInterimRzis>>;

beforeAll(async () => {
  parsed = await parseStatement(xml);
  interimDec = await parseInterimRzis(await buildInterimXlsx());
  interimNov = await parseInterimRzis(
    await buildInterimXlsx({ current: ['2026-01-01', '2026-11-30'], previous: ['2025-01-01', '2025-11-30'] }),
  );
});

const interim = (p: Awaited<ReturnType<typeof parseInterimRzis>>, over: Partial<StatementSummary> = {}) => ({
  id: 'i1',
  kind: 'interim' as const,
  periodFrom: p.header.periodFrom,
  periodTo: p.header.periodTo,
  fiscalYear: 2026,
  variant: p.header.variant,
  companyName: null,
  nip: null,
  metrics: p.metrics,
  warnings: [],
  replaced: false,
  parsed: p,
  ...over,
});

beforeEach(() => {
  svc = {
    list: jest.fn().mockResolvedValue([]),
    getByYear: jest.fn().mockResolvedValue([]),
    compare: jest.fn().mockResolvedValue([]),
    getLatestInterim: jest.fn().mockResolvedValue(null),
  };
});

const tools = (locale: 'pl' | 'en' | 'ru' = 'pl', now?: string) =>
  Object.fromEntries(
    createFinancialStatementTools(svc as never, 'u1', locale, now ? () => new Date(now) : undefined).map((t: any) => [t.name, t]),
  ) as Record<string, any>;

const pl = getFinancialStatementTranslations('pl');
const en = getFinancialStatementTranslations('en');
const howToStart = (t: typeof pl) => t.interimHowTo.slice(0, 30);

test('tool names', () => {
  expect(Object.keys(tools())).toEqual([...FINANCIAL_STATEMENT_TOOL_NAMES]);
});

test('get_financial_statement shows current and prior-year figures in pl format', async () => {
  svc.getByYear.mockResolvedValue([{ ...summary(parsed), parsed }]);
  const out = norm(await tools().get_financial_statement.invoke({ year: 2025 }));
  expect(svc.getByYear).toHaveBeenCalledWith('u1', 2025, undefined);
  expect(out).toContain('195 068,28');
  expect(out).toContain('-1831,57'); // pl-PL grouping starts at 5 digits (shared formatNumber)
  expect(out).toContain('11 188,46');
  expect(out).toContain('Rachunek zysków i strat');
  expect(out).toContain('Bilans');
});

test('section rzis omits the balance sheet', async () => {
  svc.getByYear.mockResolvedValue([{ ...summary(parsed), parsed }]);
  const out = String(await tools('en').get_financial_statement.invoke({ year: 2025, section: 'rzis' }));
  expect(out).toContain('Profit and loss account');
  expect(out).not.toContain('Balance sheet');
});

test('prior_year_mismatch warning is listed with figures', async () => {
  const warnings = [{ code: 'prior_year_mismatch' as const, details: { field: 'netResult', stored: 11000, reported: 11188.46 } }];
  svc.getByYear.mockResolvedValue([{ ...summary(parsed, { warnings }), parsed }]);
  const out = norm(await tools('en').get_financial_statement.invoke({ year: 2025 }));
  expect(out).toContain('Prior-year figures differ');
  expect(out).toContain('Net result');
  expect(out).toContain('11 000,00');
  expect(out).toContain('11 188,46');
});

test('two companies in the same year without nip asks which one', async () => {
  svc.getByYear.mockResolvedValue([
    { ...summary(parsed, { companyName: 'Alfa', nip: '1111111111' }), parsed },
    { ...summary(parsed, { companyName: 'Beta', nip: '2222222222' }), parsed },
  ]);
  const out = String(await tools('en').get_financial_statement.invoke({ year: 2025 }));
  expect(out).toContain('several companies');
  expect(out).toContain('Alfa');
  expect(out).toContain('Beta');
  expect(out).not.toContain('|');
});

test('empty list and missing year are localized', async () => {
  expect(String(await tools('pl').list_financial_statements.invoke({}))).toContain('Brak przesłanych');
  expect(String(await tools('en').get_financial_statement.invoke({ year: 2020 }))).toContain('2020');
});

test('service error returns Error: errorFetch', async () => {
  svc.list.mockRejectedValue(new Error('db down'));
  expect(String(await tools('en').list_financial_statements.invoke({}))).toBe('Error: Failed to fetch financial statements.');
});

test('list and compare render tables with localized headings', async () => {
  const rows = [summary(parsed, { fiscalYear: 2024 }), summary(parsed)];
  svc.list.mockResolvedValue(rows);
  svc.compare.mockResolvedValue(rows);
  expect(String(await tools('ru').list_financial_statements.invoke({}))).toContain('Загруженные финансовые отчёты');
  const out = norm(await tools('en').compare_financial_statements.invoke({ years: [2024, 2025, 2023] }));
  expect(out).toContain('Financial statements comparison');
  expect(out).toContain('195 068,28');
  expect(out).toContain('No uploaded statement for 2023.');
});

test('compare requires 2-5 years', async () => {
  await expect(tools().compare_financial_statements.invoke({ years: [2025] })).rejects.toBeTruthy();
});

test.each([
  ['pl', '+63,3%'],
  ['ru', '+63,3%'],
  ['en', '+63.3%'],
] as const)('change percent is locale-aware (%s)', async (locale, expected) => {
  svc.getByYear.mockResolvedValue([{ ...summary(parsed), parsed }]);
  const out = norm(await tools(locale).get_financial_statement.invoke({ year: 2025 }));
  expect(out).toContain(`| ${expected} |`);
});

test('same company with differently formatted nip does not trigger a company choice', async () => {
  svc.getByYear.mockResolvedValue([
    { ...summary(parsed, { nip: '123-456-32-18' }), parsed },
    { ...summary(parsed, { nip: '1234563218' }), parsed },
  ]);
  const out = String(await tools('en').get_financial_statement.invoke({ year: 2025 }));
  expect(out).not.toContain('several companies');
});

test('FINANCIAL_STATEMENT_TOOL_NAMES has 4 entries', () => {
  expect(FINANCIAL_STATEMENT_TOOL_NAMES).toHaveLength(4);
  expect(FINANCIAL_STATEMENT_TOOL_NAMES).toContain('get_current_result');
});

describe('get_current_result', () => {
  test('returns result with as-of date and caveat', async () => {
    svc.getLatestInterim.mockResolvedValue(interim(interimDec));
    const out = norm(await tools('pl', '2026-12-12T10:00:00Z').get_current_result.invoke({}));
    expect(svc.getLatestInterim).toHaveBeenCalledWith('u1', 2026, undefined);
    expect(out).toContain('12.12.2026');
    expect(out).toContain(pl.interimTitle.replace('{date}', '12.12.2026'));
    expect(out).toContain('18 800,00');
    expect(out).toContain('9400,00'); // previous-period F (pl grouping starts at 5 digits)
    expect(out).toContain(pl.interimCaveat);
    expect(out).not.toContain(pl.interimStale.split('{days}')[0]);
    expect(out).not.toContain(howToStart(pl));
    for (const label of ['A.', 'B.', 'C.', 'D.', 'E.', 'F.']) expect(out).toMatch(new RegExp(`\\| ${label.replace('.', '\\.')}`));
  });

  test('stale when more than 30 days', async () => {
    svc.getLatestInterim.mockResolvedValue(interim(interimDec));
    const out = norm(await tools('en', '2027-01-20T10:00:00Z').get_current_result.invoke({ year: 2026 }));
    expect(svc.getLatestInterim).toHaveBeenCalledWith('u1', 2026, undefined);
    expect(out).toContain(en.interimStale.replace('{days}', '39'));
    expect(out).toContain(en.interimHowTo);
    expect(out).toContain(en.interimCaveat);
  });

  test('none uploaded', async () => {
    const out = norm(await tools('pl', '2026-12-12T10:00:00Z').get_current_result.invoke({}));
    expect(out).toContain(pl.interimNone.replace('{year}', '2026'));
    expect(out).toContain(pl.interimHowTo);
    // Still answers: tells the model to fall back to the document-based estimate.
    expect(out).toContain('call get_financial_summary for 2026');
    expect(out).toContain('not the accounting result');
  });

  test('default year follows Warsaw time', async () => {
    await tools('pl', '2026-12-31T23:30:00Z').get_current_result.invoke({});
    expect(svc.getLatestInterim).toHaveBeenCalledWith('u1', 2027, undefined);
  });

  test('passes nip when given', async () => {
    await tools('pl', '2026-12-12T10:00:00Z').get_current_result.invoke({ year: 2026, nip: '1234567890' });
    expect(svc.getLatestInterim).toHaveBeenCalledWith('u1', 2026, '1234567890');
  });

  test('currentMonthCovered false adds the caveat even when not stale', async () => {
    svc.getLatestInterim.mockResolvedValue(interim(interimNov));
    const out = norm(await tools('pl', '2026-12-05T10:00:00Z').get_current_result.invoke({}));
    expect(out).toContain('30.11.2026');
    expect(out).toContain(pl.interimCaveat);
    expect(out).not.toContain(pl.interimStale.split('{days}')[0]);
  });

  test('shows the payroll estimate line mid-month and omits it at month end', async () => {
    svc.getLatestInterim.mockResolvedValue(interim(interimDec));
    const mid = norm(await tools('pl', '2026-12-12T10:00:00Z').get_current_result.invoke({}));
    // B_III 70 000 over 11 full months = 6363,64; 18 800 - 6363,64 = 12 436,36
    expect(mid).toContain('Wynagrodzenia za grudzień');
    expect(mid).toContain('6363,64');
    expect(mid).toContain('12 436,36');

    svc.getLatestInterim.mockResolvedValue(interim(interimNov));
    const end = norm(await tools('pl', '2026-12-05T10:00:00Z').get_current_result.invoke({}));
    expect(end).not.toContain(pl.interimPayrollEstimate.split('{month}')[0]);
  });

  test('result_mismatch warning is localized', async () => {
    svc.getLatestInterim.mockResolvedValue(interim(interimDec, { warnings: [{ code: 'result_mismatch' }] }));
    const out = norm(await tools('en', '2026-12-12T10:00:00Z').get_current_result.invoke({}));
    expect(out).toContain(en.warnResultMismatch);
    expect(out).not.toContain('result_mismatch');
  });

  test('service error returns Error: errorFetch', async () => {
    svc.getLatestInterim.mockRejectedValue(new Error('db down'));
    expect(String(await tools('en').get_current_result.invoke({}))).toBe('Error: Failed to fetch financial statements.');
  });
});

test('list shows interim rows with interimLabel and no balance metrics', async () => {
  svc.list.mockResolvedValue([summary(parsed), interim(interimDec)]);
  const out = norm(await tools('pl').list_financial_statements.invoke({}));
  expect(out).toContain(pl.interimLabel.replace('{date}', '12.12.2026'));
  expect(out).toContain('18 800,00');
  expect(out).not.toContain(pl.metricTotalAssets);
  expect(out).not.toContain(pl.metricEquity);
});

test('get_financial_statement and compare never call getLatestInterim', async () => {
  svc.getByYear.mockResolvedValue([{ ...summary(parsed), parsed }]);
  svc.compare.mockResolvedValue([summary(parsed, { fiscalYear: 2024 }), summary(parsed)]);
  await tools().get_financial_statement.invoke({ year: 2025 });
  await tools().compare_financial_statements.invoke({ years: [2024, 2025] });
  expect(svc.getLatestInterim).not.toHaveBeenCalled();
});
