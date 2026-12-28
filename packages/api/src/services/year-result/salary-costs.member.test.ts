import { createSalaryCostsSources, SalaryCostsSourceDeps } from './salary-costs.sources';

describe('salary costs — a member is not the company', () => {
  it('hr returns nothing for a member, so their own payslips never pass for company salaries', async () => {
    const findMany = jest.fn().mockResolvedValue([{ grossAmount: '8000', totalEmployerCost: '9000', contract: { type: 'employment' } }]);
    const deps = {
      statements: { getLatestInterim: jest.fn() }, credentials: { getWFirmaCredentials: jest.fn() }, wfirmaFor: jest.fn(),
      prisma: { payrollRecord: { findMany } },
      hrAccessFor: jest.fn().mockResolvedValue({ historyWhere: { organizationId: 'o1', linkedUserId: 'u1' }, canCreate: false }),
    } as unknown as SalaryCostsSourceDeps;
    await expect(createSalaryCostsSources(deps).hr('u1', 2026)).resolves.toEqual({ byType: {} });
    expect(findMany).not.toHaveBeenCalled();
  });
});
