import { PayrollService } from '../payroll.service';
import { buildHrAccess } from '../hr-access';
import { getAccessInfo } from '../hr-access-info';

jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });
const list = () => ({ payrollRecord: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) } }) as any;

describe('payroll read scope: chat vs /hr', () => {
  it('the chat (no scope) still reaches an org member\'s personal payroll as well as their linked card history', async () => {
    const p = list();
    await new PayrollService(p).getPayrollRecords(member);
    expect(p.payrollRecord.findMany.mock.calls[0][0].where.employee).toEqual({ OR: [member.historyWhere, member.employeeWhere] });
  });

  it('/hr (scope hr) reads only the organization history scope', async () => {
    const p = list();
    await new PayrollService(p).getPayrollRecords(admin, { scope: 'hr' });
    expect(p.payrollRecord.findMany.mock.calls[0][0].where.employee).toEqual(admin.historyWhere);
  });
});

describe('payroll writes on a former employee', () => {
  const former = { id: 'p1', source: 'calculated', employee: { userId: 'u1', organizationId: 'o1', deletedAt: new Date() } };

  it('mark paid finds a deleted employee\'s row through the history scope', async () => {
    const p = { payrollRecord: { findFirst: jest.fn().mockResolvedValue(former), update: jest.fn().mockResolvedValue({ id: 'p1' }) } } as any;
    await expect(new PayrollService(p).markPayrollPaid(admin, 'p1', true)).resolves.toEqual({ id: 'p1' });
    expect(p.payrollRecord.findFirst.mock.calls[0][0].where.employee).toEqual({ OR: [admin.historyWhere, admin.employeeWhere] });
  });

  it('delete uses the same scope', async () => {
    const p = { payrollRecord: { findFirst: jest.fn().mockResolvedValue(former), delete: jest.fn().mockResolvedValue({ id: 'p1' }) } } as any;
    await new PayrollService(p).deletePayrollRecord(admin, 'p1');
    expect(p.payrollRecord.findFirst.mock.calls[0][0].where.employee).toEqual({ OR: [admin.historyWhere, admin.employeeWhere] });
  });
});

describe('access info after a re-hire', () => {
  it('prefers the active linked card over a deleted one', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'new' });
    await getAccessInfo({ employee: { findFirst } } as any, member);
    expect(findFirst.mock.calls[0][0].orderBy).toEqual([{ deletedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }]);
  });
});
