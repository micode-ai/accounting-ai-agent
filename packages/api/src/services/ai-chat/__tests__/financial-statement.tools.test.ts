import fs from 'fs';
import path from 'path';
import { createFinancialStatementTools, FINANCIAL_STATEMENT_TOOL_NAMES } from '../tools/financial-statement.tools';
import { parseStatement } from '../../financial-statements/statement-parser';
import type { StatementSummary } from '../../financial-statements/financial-statement.service';

const xml = fs.readFileSync(path.join(__dirname, '../../financial-statements/__tests__/fixtures/mikro-2025-new.xml'), 'utf8');

const norm = (s: unknown) => String(s).replace(/[\u00a0\u202f]/g, ' ');

const summary = (parsed: Awaited<ReturnType<typeof parseStatement>>, over: Partial<StatementSummary> = {}): StatementSummary => ({
  id: 's1',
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

let svc: { list: jest.Mock; getByYear: jest.Mock; compare: jest.Mock };
let parsed: Awaited<ReturnType<typeof parseStatement>>;

beforeAll(async () => {
  parsed = await parseStatement(xml);
});

beforeEach(() => {
  svc = {
    list: jest.fn().mockResolvedValue([]),
    getByYear: jest.fn().mockResolvedValue([]),
    compare: jest.fn().mockResolvedValue([]),
  };
});

const tools = (locale: 'pl' | 'en' | 'ru' = 'pl') =>
  Object.fromEntries(createFinancialStatementTools(svc as never, 'u1', locale).map((t: any) => [t.name, t])) as Record<string, any>;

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
