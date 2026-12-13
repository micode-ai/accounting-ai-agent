import { createSalaryCostsSources, SalaryCostsSourceDeps } from './salary-costs.sources';

const U = 'user-1';

function deps(overrides: Partial<SalaryCostsSourceDeps> = {}): SalaryCostsSourceDeps {
  return {
    statements: { getLatestInterim: jest.fn().mockResolvedValue(null) },
    credentials: { getWFirmaCredentials: jest.fn().mockResolvedValue(null) },
    wfirmaFor: jest.fn(),
    prisma: { payrollRecord: { findMany: jest.fn().mockResolvedValue([]) } },
    hrAccessFor: jest.fn().mockResolvedValue({ aggregateWhere: { deletedAt: null, userId: U, organizationId: null } }),
    ...overrides,
  } as unknown as SalaryCostsSourceDeps;
}

describe('salary costs sources', () => {
  it('hr counts only what the access aggregate filter allows (a member sees only their own card)', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const memberWhere = { deletedAt: null, organizationId: 'o1', linkedUserId: U };
    const hrAccessFor = jest.fn().mockResolvedValue({ aggregateWhere: memberWhere });
    await createSalaryCostsSources(deps({ prisma: { payrollRecord: { findMany } } as any, hrAccessFor })).hr(U, 2026);
    expect(hrAccessFor).toHaveBeenCalledWith(U);
    expect(findMany.mock.calls[0][0].where).toEqual({ employee: memberWhere, period: { startsWith: '2026-' } });
  });

  it('hr groups the year payroll records by contract type', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { grossAmount: '8000', bonuses: '500', totalEmployerCost: '10200', contract: { type: 'employment' } },
      { grossAmount: '5000', bonuses: '0', totalEmployerCost: '5900', contract: { type: 'board_resolution' } },
      { grossAmount: '5000', bonuses: '0', totalEmployerCost: '5900', contract: { type: 'board_resolution' } },
    ]);
    const d = deps({ prisma: { payrollRecord: { findMany } } as any });
    await expect(createSalaryCostsSources(d).hr(U, 2026)).resolves.toEqual({
      byType: {
        employment: { gross: 8500, employerCost: 10200, count: 1 },
        board_resolution: { gross: 10000, employerCost: 11800, count: 2 },
      },
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { employee: { deletedAt: null, userId: U, organizationId: null }, period: { startsWith: '2026-' } },
    }));
  });

  it('rzisPayroll reads line B.III of the latest interim RZiS', async () => {
    const statement = {
      periodTo: '2026-12-12',
      parsed: { incomeStatement: { children: [{ code: 'B', current: 1, children: [{ code: 'B_III', current: 84000 }] }] } },
    };
    const d = deps({ statements: { getLatestInterim: jest.fn().mockResolvedValue(statement) } as any });
    await expect(createSalaryCostsSources(d).rzisPayroll(U, 2026)).resolves.toEqual({ payrollYtd: 84000, periodTo: '2026-12-12' });
  });

  it('rzisPayroll is null without an interim RZiS', async () => {
    await expect(createSalaryCostsSources(deps()).rzisPayroll(U, 2026)).resolves.toBeNull();
  });

  it('wfirmaConnected requires the user own credentials', async () => {
    await expect(createSalaryCostsSources(deps()).wfirmaConnected(U)).resolves.toBe(false);
  });

  it('kpirSalaries prefers the last year-to-date total row', async () => {
    const wf = { getTaxRegisters: jest.fn().mockResolvedValue({
      entries: [], sums: [{ expenseSalaries: 1 }], totalSums: [{ expenseSalaries: 100 }, { expenseSalaries: 30000 }],
    }) };
    const d = deps({ wfirmaFor: jest.fn().mockResolvedValue(wf) });
    await expect(createSalaryCostsSources(d).kpirSalaries(U, 2026)).resolves.toBe(30000);
  });

  it('kpirSalaries respects the wFirma plan limit', async () => {
    const wf = { getTaxRegisters: jest.fn() };
    const d = deps({ wfirmaFor: jest.fn().mockResolvedValue(wf), canCallWFirma: jest.fn().mockResolvedValue(false) });
    await expect(createSalaryCostsSources(d).kpirSalaries(U, 2026)).rejects.toThrow(/limit/);
    expect(wf.getTaxRegisters).not.toHaveBeenCalled();
  });
});
