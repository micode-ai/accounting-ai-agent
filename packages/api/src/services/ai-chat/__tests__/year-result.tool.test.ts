import { createEstimateYearResultTool, formatYearResult } from '../tools/year-result.tool';
import type { YearResult } from '../../year-result/year-result.service';

const HOWTO = 'HOWTO-STEPS';
const norm = (s: unknown) => String(s).replace(/[  ]/g, ' ');
const base = { year: 2026, unavailable: [] as YearResult['unavailable'] };
const NEVER_UNPAID = /never (say|report).*unpaid/i;

describe('formatYearResult', () => {
  it('rzis: exact accounting result, no export steps', () => {
    const out = norm(formatYearResult({ ...base, level: 'rzis', netResult: 12000, revenue: 50000, asOf: '2026-12-12' }, HOWTO));
    expect(out).toContain('Source: interim RZiS from wFirma (as of 2026-12-12)');
    expect(out).toContain('Confidence: exact (accounting result)');
    expect(out).toContain('12 000,00 PLN');
    expect(out).not.toContain(HOWTO);
  });

  it('kpir: exact for KPiR taxpayers, with export steps', () => {
    const out = norm(formatYearResult({ ...base, level: 'kpir', income: 100, expense: 40, result: 60 }, HOWTO));
    expect(out).toContain('Source: wFirma KPiR');
    expect(out).toContain('Confidence: exact for KPiR taxpayers (tax result, not the accounting result)');
    expect(out).toContain(HOWTO);
    expect(out).toMatch(NEVER_UNPAID);
  });

  it('documents: estimate, names what is missing', () => {
    const out = norm(formatYearResult({ ...base, level: 'documents', revenue: 1500, expenses: 300, result: 1200 }, HOWTO));
    expect(out).toContain('Confidence: estimate');
    expect(out).toContain('not the accounting result');
    expect(out).toContain('payroll, depreciation, ZUS');
    expect(out).toMatch(NEVER_UNPAID);
  });

  it('own data with ksef only: rough, gross, bank side missing', () => {
    const out = norm(formatYearResult({
      ...base, level: 'own_data', bank: null,
      ksef: { salesGross: 1230, salesCount: 1, purchasesGross: 0, purchasesCount: 0 },
    }, HOWTO));
    expect(out).toContain('Confidence: rough');
    expect(out).toContain('gross');
    expect(out).toContain('Missing: business account expenses (AI Budget not connected)');
    expect(out).toMatch(NEVER_UNPAID);
  });

  it('own data with bank only lists other currencies', () => {
    const out = norm(formatYearResult({
      ...base, level: 'own_data', ksef: null, bank: { totalPln: 400, count: 3, otherCurrencies: ['EUR'] },
    }, HOWTO));
    expect(out).toContain('400,00 PLN');
    expect(out).toContain('EUR');
    expect(out).toContain('Missing: sales');
  });

  it('none: asks the user for their figures', () => {
    const out = norm(formatYearResult({ ...base, level: 'none' }, HOWTO));
    expect(out).toContain('Ask the user for their approximate revenue and costs');
    expect(out).toContain(HOWTO);
  });

  it('renders unavailable sources', () => {
    const out = norm(formatYearResult({ ...base, unavailable: ['kpir'], level: 'documents', revenue: 1, expenses: 0, result: 1 }, HOWTO));
    expect(out).toContain('Unavailable right now: wFirma KPiR');
  });
});

describe('estimate_year_result tool', () => {
  it('defaults to the current Warsaw year', async () => {
    const estimate = jest.fn().mockResolvedValue({ ...base, level: 'none' });
    const t = createEstimateYearResultTool({ estimate }, 'u1', 'en', () => new Date('2026-12-13T10:00:00Z'));
    await t.invoke({});
    expect(estimate).toHaveBeenCalledWith('u1', 2026);
  });

  it('returns an error string when the estimate throws', async () => {
    const estimate = jest.fn().mockRejectedValue(new Error('boom'));
    const t = createEstimateYearResultTool({ estimate }, 'u1', 'en');
    expect(String(await t.invoke({ year: 2026 }))).toMatch(/^Error:/);
  });
});
