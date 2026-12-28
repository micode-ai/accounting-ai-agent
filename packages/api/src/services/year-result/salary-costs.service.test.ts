import { SalaryCostsService, SalaryCostsSources, HrTotals } from './salary-costs.service';

const U = 'user-1';
const Y = 2026;
const noHr: HrTotals = { byType: {} };

function sources(overrides: Partial<Record<keyof SalaryCostsSources, jest.Mock>> = {}) {
  return {
    hr: jest.fn().mockResolvedValue(noHr),
    rzisPayroll: jest.fn().mockResolvedValue(null),
    wfirmaConnected: jest.fn().mockResolvedValue(false),
    kpirSalaries: jest.fn().mockResolvedValue(0),
    ...overrides,
  };
}

const hrWithBoard: HrTotals = {
  byType: {
    employment: { gross: 10000, employerCost: 12000, count: 2 },
    board_resolution: { gross: 5000, employerCost: 5900, count: 1 },
  },
};

describe('SalaryCostsService.get', () => {
  it('uses HR payroll records when they exist', async () => {
    const s = sources({ hr: jest.fn().mockResolvedValue(hrWithBoard) });
    const r = await new SalaryCostsService(s).get(U, Y, 'all');
    expect(r).toMatchObject({ level: 'hr', gross: 15000, employerCost: 17900, count: 3 });
  });

  it('kind all prefers the RZiS total over partial HR records', async () => {
    const s = sources({
      hr: jest.fn().mockResolvedValue(hrWithBoard),
      rzisPayroll: jest.fn().mockResolvedValue({ payrollYtd: 84000, periodTo: '2026-12-12' }),
    });
    const r = await new SalaryCostsService(s).get(U, Y, 'all');
    expect(r).toMatchObject({ level: 'rzis', payrollYtd: 84000 });
  });

  it('board_resolution prefers HR records over the RZiS total', async () => {
    const s = sources({
      hr: jest.fn().mockResolvedValue(hrWithBoard),
      rzisPayroll: jest.fn().mockResolvedValue({ payrollYtd: 84000, periodTo: '2026-12-12' }),
    });
    const r = await new SalaryCostsService(s).get(U, Y, 'board_resolution');
    expect(r).toMatchObject({ level: 'hr', gross: 5000 });
  });

  it('board_resolution uses only HR records of that type', async () => {
    const s = sources({ hr: jest.fn().mockResolvedValue(hrWithBoard) });
    const r = await new SalaryCostsService(s).get(U, Y, 'board_resolution');
    expect(r).toMatchObject({ level: 'hr', gross: 5000, employerCost: 5900, count: 1 });
  });

  it('board_resolution without such HR records falls back to the RZiS total', async () => {
    const s = sources({
      hr: jest.fn().mockResolvedValue({ byType: { employment: { gross: 1, employerCost: 1, count: 1 } } }),
      rzisPayroll: jest.fn().mockResolvedValue({ payrollYtd: 84000, periodTo: '2026-12-12' }),
    });
    const r = await new SalaryCostsService(s).get(U, Y, 'board_resolution');
    expect(r).toMatchObject({ level: 'rzis', payrollYtd: 84000, asOf: '2026-12-12', kind: 'board_resolution' });
  });

  it('uses RZiS line B.III when the HR module is empty', async () => {
    const s = sources({ rzisPayroll: jest.fn().mockResolvedValue({ payrollYtd: 84000, periodTo: '2026-12-12' }) });
    const r = await new SalaryCostsService(s).get(U, Y, 'all');
    expect(r).toMatchObject({ level: 'rzis', payrollYtd: 84000, asOf: '2026-12-12' });
    expect(s.wfirmaConnected).not.toHaveBeenCalled();
  });

  it('uses the KPiR salaries column when connected and no RZiS', async () => {
    const s = sources({ wfirmaConnected: jest.fn().mockResolvedValue(true), kpirSalaries: jest.fn().mockResolvedValue(30000) });
    const r = await new SalaryCostsService(s).get(U, Y, 'all');
    expect(r).toMatchObject({ level: 'kpir', salaries: 30000 });
  });

  it('returns none when no source has figures', async () => {
    const s = sources({ wfirmaConnected: jest.fn().mockResolvedValue(true) });
    const r = await new SalaryCostsService(s).get(U, Y, 'all');
    expect(r).toEqual({ level: 'none', year: Y, kind: 'all', unavailable: [] });
  });

  it('a failing source is reported and skipped', async () => {
    const s = sources({
      hr: jest.fn().mockRejectedValue(new Error('db')),
      rzisPayroll: jest.fn().mockResolvedValue({ payrollYtd: 100, periodTo: '2026-06-30' }),
    });
    const r = await new SalaryCostsService(s).get(U, Y, 'board_resolution');
    expect(r).toMatchObject({ level: 'rzis', unavailable: ['hr'] });
  });
});
