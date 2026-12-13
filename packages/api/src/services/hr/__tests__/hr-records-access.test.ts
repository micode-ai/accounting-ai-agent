import { ContractService } from '../contract.service';
import { PayrollService } from '../payroll.service';
import { AbsenceService } from '../absence.service';
import { HRService } from '../hr.service';
import { buildHrAccess, HrAdminOnlyError } from '../hr-access';

const member = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: false });
const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const ownOrgEmployee = { id: 'e1', userId: 'u9', organizationId: 'o1', linkedUserId: 'u1' };

function makePrisma() {
  return {
    employee: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
    employmentContract: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ id: 'c-new' }),
      update: jest.fn().mockResolvedValue({ id: 'c1' }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    payrollRecord: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn(),
      delete: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _sum: {}, _max: { period: null } }),
    },
    absence: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    user: { findUnique: jest.fn() },
  } as any;
}

describe('payroll under HR access', () => {
  it('a member lists payroll filtered by their history access filter (former employees kept)', async () => {
    const prisma = makePrisma();
    await new PayrollService(prisma).getPayrollRecords(member, {});
    expect(prisma.payrollRecord.findMany.mock.calls[0][0].where.employee).toEqual({ OR: [member.historyWhere, member.employeeWhere] });
  });

  it('a member cannot mark their own organization payroll paid', async () => {
    const prisma = makePrisma();
    prisma.payrollRecord.findFirst.mockResolvedValue({ id: 'p1', employee: ownOrgEmployee });
    await expect(new PayrollService(prisma).markPayrollPaid(member, 'p1', true)).rejects.toBeInstanceOf(HrAdminOnlyError);
    expect(prisma.payrollRecord.update).not.toHaveBeenCalled();
  });

  it("a colleague's payroll by id is not found for a member", async () => {
    const prisma = makePrisma();
    expect(await new PayrollService(prisma).markPayrollPaid(member, 'p-colleague', true)).toBeNull();
    expect(prisma.payrollRecord.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'p-colleague',
      employee: { OR: [member.historyWhere, member.employeeWhere] },
    });
    expect(await new PayrollService(prisma).deletePayrollRecord(member, 'p-colleague')).toBeNull();
  });

  it('a member cannot save payroll for their organization card', async () => {
    const prisma = makePrisma();
    prisma.employmentContract.findFirst.mockResolvedValue({ id: 'c1', employeeId: 'e1', employee: ownOrgEmployee });
    await expect(new PayrollService(prisma).savePayrollRecord(member, 'c1', '2026-05')).rejects.toBeInstanceOf(
      HrAdminOnlyError,
    );
  });
});

describe('contracts under HR access', () => {
  it("a colleague's contract is not visible to a member", async () => {
    const prisma = makePrisma();
    const svc = new ContractService(prisma);
    expect(await svc.getContractById(member, 'c-colleague')).toBeNull();
    expect(prisma.employmentContract.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'c-colleague',
      employee: member.employeeWhere,
    });
    expect(await svc.updateContract(member, 'c-colleague', { position: 'x' })).toBeNull();
    expect(await svc.terminateContract(member, 'c-colleague', new Date())).toBeNull();
  });

  it('a member cannot update their own organization contract', async () => {
    const prisma = makePrisma();
    prisma.employmentContract.findFirst.mockResolvedValue({ id: 'c1', employee: ownOrgEmployee });
    await expect(new ContractService(prisma).updateContract(member, 'c1', { position: 'x' })).rejects.toBeInstanceOf(
      HrAdminOnlyError,
    );
  });

  it('an admin creates a contract for an organization employee', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(ownOrgEmployee);
    await new ContractService(prisma).createContract(admin, {
      employeeId: 'e1', type: 'employment', startDate: new Date(), baseSalaryGross: 5000,
    } as any);
    expect(prisma.employee.findFirst.mock.calls[0][0].where).toEqual({ id: 'e1', ...admin.employeeWhere });
    expect(prisma.employmentContract.create).toHaveBeenCalled();
  });
});

describe('absences under HR access', () => {
  it('a member cannot add an absence to their organization card', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(ownOrgEmployee);
    await expect(new AbsenceService(prisma).createAbsence(member, {
      employeeId: 'e1', type: 'vacation', startDate: new Date(), endDate: new Date(), businessDays: 1,
    } as any)).rejects.toBeInstanceOf(HrAdminOnlyError);
    expect(prisma.absence.create).not.toHaveBeenCalled();
  });

  it("a colleague's absence is not found for a member", async () => {
    const prisma = makePrisma();
    expect(await new AbsenceService(prisma).deleteAbsence(member, 'a-colleague')).toBeNull();
    expect(prisma.absence.findFirst.mock.calls[0][0].where).toMatchObject({ employee: member.employeeWhere });
  });
});

describe('HR summary', () => {
  it('an admin aggregates organization records only', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({ organizationId: 'o1', orgMembershipStatus: 'active', orgRole: 'admin' });
    await new HRService(prisma).getHRSummary('u1');
    expect(prisma.employee.count.mock.calls[0][0].where).toEqual({ ...admin.aggregateWhere, isActive: true });
    expect(prisma.payrollRecord.aggregate.mock.calls[0][0].where).toEqual({ employee: admin.aggregateWhere });
    expect(prisma.employmentContract.groupBy.mock.calls[0][0].where).toEqual({
      status: 'active',
      employee: admin.aggregateWhere,
    });
  });
});
