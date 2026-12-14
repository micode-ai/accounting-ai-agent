import { PayrollService } from '../payroll.service';
import { HRService } from '../hr.service';
import { buildHrAccess } from '../hr-access';
import { redactEmployerCost, EMPLOYER_COST_FIELDS } from '../payroll-redaction';
import { createSalaryCostsSources } from '../../year-result/salary-costs.sources';

jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });

const row = () => ({
  id: 'p1', period: '2026-12', grossAmount: 8000, netAmount: 5812, totalEmployerCost: 9638, zusEmployerTotal: 1638,
  zusEmerytalneEmployer: 780.8, zusRentoweEmployer: 520, zusWypadkowe: 133.6, zusFP: 196, zusFGSP: 8,
  employee: { id: 'e1', userId: 'u1', organizationId: 'o1', linkedUserId: 'u2', deletedAt: null },
});

function prismaWith(rows: unknown[]) {
  return {
    payrollRecord: { findMany: jest.fn().mockResolvedValue(rows), count: jest.fn().mockResolvedValue(rows.length) },
  } as any;
}

describe('employer cost redaction', () => {
  it('lists the seven employer fields', () => {
    expect([...EMPLOYER_COST_FIELDS].sort()).toEqual(['totalEmployerCost', 'zusEmerytalneEmployer', 'zusEmployerTotal',
      'zusFGSP', 'zusFP', 'zusRentoweEmployer', 'zusWypadkowe'].sort());
  });

  it('a member gets payroll rows with all seven employer fields null', async () => {
    const svc = new PayrollService(prismaWith([row()]));
    const { data } = await svc.getPayrollRecords(member);
    for (const f of EMPLOYER_COST_FIELDS) expect((data[0] as any)[f]).toBeNull();
    expect((data[0] as any).netAmount).toBe(5812);
  });

  it('an admin keeps employer cost', async () => {
    const { data } = await new PayrollService(prismaWith([row()])).getPayrollRecords(admin);
    expect((data[0] as any).totalEmployerCost).toBe(9638);
  });

  it('redactEmployerCost leaves a record the caller can write untouched', () => {
    const r = row();
    expect(redactEmployerCost(r, admin)).toBe(r);
  });

  it('reads through the history scope so a soft-deleted linked card still shows its rows', async () => {
    const prisma = prismaWith([]);
    await new PayrollService(prisma).getPayrollRecords(member);
    expect(prisma.payrollRecord.findMany.mock.calls[0][0].where.employee.OR).toContainEqual(member.historyWhere);
  });

  it('a member cannot calculate payroll (employer cost would leak)', async () => {
    const prisma = { employmentContract: { findFirst: jest.fn().mockResolvedValue({
      id: 'c1', employeeId: 'e1', type: 'employment', baseSalaryGross: 8000, employee: row().employee,
    }) } } as any;
    await expect(new PayrollService(prisma).calculatePayroll(member, 'c1', '2026-12')).rejects.toMatchObject({ code: 'hr_admin_only' });
  });

  it('HR summary hides the monthly employer cost from a member', async () => {
    const prisma = {
      employee: { count: jest.fn().mockResolvedValue(1) },
      employmentContract: { groupBy: jest.fn().mockResolvedValue([]) },
      payrollRecord: { aggregate: jest.fn().mockResolvedValue({ _sum: { totalEmployerCost: 9638 }, _max: { period: '2026-12' } }) },
      organizationMember: { findFirst: jest.fn() },
    } as any;
    const svc = new HRService(prisma);
    (svc as any).access = jest.fn().mockResolvedValue(member);
    await expect(svc.getHRSummary('u2')).resolves.toMatchObject({ totalMonthlyPayroll: null });
  });

  it('salary costs HR level hides employer cost from a member', async () => {
    const findMany = jest.fn().mockResolvedValue([{ grossAmount: '8000', totalEmployerCost: '9638', contract: { type: 'employment' } }]);
    const sources = createSalaryCostsSources({
      prisma: { payrollRecord: { findMany } } as any,
      hrAccessFor: jest.fn().mockResolvedValue(member),
      statements: {} as any, wfirma: {} as any,
    } as any);
    // A member's own payslip is not the company's salary cost: nothing is returned, so no employer cost either.
    await expect(sources.hr('u2', 2026)).resolves.toEqual({ byType: {} });
    expect(findMany).not.toHaveBeenCalled();
  });
});
