import { createGetSalaryCostsTool, formatSalaryCosts } from '../tools/salary-costs.tool';
import type { SalaryCosts } from '../../year-result/salary-costs.service';

const norm = (s: unknown) => String(s).replace(/[\u00a0\u202f]/g, ' ');
const NOW = new Date('2026-12-13T10:00:00Z');
const all = { year: 2026, kind: 'all' as const, unavailable: [] as SalaryCosts['unavailable'] };
const board = { ...all, kind: 'board_resolution' as const };

describe('formatSalaryCosts', () => {
  it('hr: totals with the in-app source and breakdown', () => {
    const out = norm(formatSalaryCosts({
      ...all, level: 'hr', gross: 15000, employerCost: 17900, count: 3,
      byType: { employment: { gross: 10000, employerCost: 12000, count: 2 }, board_resolution: { gross: 5000, employerCost: 5900, count: 1 } },
    }, NOW));
    expect(out).toContain('Source: payroll records saved in this app (HR module)');
    expect(out).toContain('15 000,00 PLN');
    expect(out).toContain('board remuneration under uchwała');
    expect(out).toContain('only payroll recorded in this app');
  });

  it('rzis: B.III total incl. employer ZUS and board remuneration', () => {
    const out = norm(formatSalaryCosts({ ...all, level: 'rzis', payrollYtd: 84000, asOf: '2026-12-12' }, NOW));
    expect(out).toContain('84 000,00 PLN');
    expect(out).toContain('Source: interim RZiS line B.III (as of 2026-12-12)');
    expect(out).toContain('includes employer ZUS');
    expect(out).toContain('board remuneration');
  });

  it('rzis for board_resolution says it cannot be separated and how to fix that', () => {
    const out = norm(formatSalaryCosts({ ...board, level: 'rzis', payrollYtd: 84000, asOf: '2026-12-12' }, NOW));
    expect(out).toContain('cannot be separated');
    expect(out).toContain('board_resolution');
  });

  it('rzis older than 30 days is flagged', () => {
    const out = norm(formatSalaryCosts({ ...all, level: 'rzis', payrollYtd: 1000, asOf: '2026-03-31' }, NOW));
    expect(out).toMatch(/257 days old/);
  });

  it('kpir: salaries column', () => {
    const out = norm(formatSalaryCosts({ ...all, level: 'kpir', salaries: 30000 }, NOW));
    expect(out).toContain('Source: wFirma KPiR (salaries column)');
    expect(out).toContain('30 000,00 PLN');
  });

  it('none: never claims nothing was paid', () => {
    const out = norm(formatSalaryCosts({ ...all, level: 'none' }, NOW));
    expect(out).toContain('Do not say that nothing was paid');
    expect(out).toContain('interim RZiS');
  });

  it('renders unavailable sources', () => {
    const out = norm(formatSalaryCosts({ ...all, unavailable: ['hr'], level: 'none' }, NOW));
    expect(out).toContain('Unavailable right now: HR module');
  });
});

describe('get_salary_costs tool', () => {
  it('defaults to the current year and kind all', async () => {
    const get = jest.fn().mockResolvedValue({ ...all, level: 'none' });
    await createGetSalaryCostsTool({ get }, 'u1', () => NOW).invoke({});
    expect(get).toHaveBeenCalledWith('u1', 2026, 'all');
  });

  it('returns an error string when the service throws', async () => {
    const get = jest.fn().mockRejectedValue(new Error('x'));
    expect(String(await createGetSalaryCostsTool({ get }, 'u1').invoke({ year: 2026, kind: 'board_resolution' }))).toMatch(/^Error:/);
  });
});
