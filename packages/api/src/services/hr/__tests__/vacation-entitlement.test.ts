import { AbsenceService } from '../absence.service';
import { buildHrAccess } from '../hr-access';
import { getAccessInfo } from '../hr-access-info';
import { CreateEmployeeSchema, UpdateEmployeeSchema } from '../../../types/hr.types';

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });
const personal = buildHrAccess('u3', { type: 'user', id: 'u3', isOrgAdmin: false });

function prismaWith(employee: unknown, used = 7) {
  return {
    employee: { findFirst: jest.fn().mockResolvedValue(employee) },
    absence: { aggregate: jest.fn().mockResolvedValue({ _sum: { businessDays: used } }) },
  } as never;
}

describe('vacation entitlement', () => {
  it('balance uses the stored 20 days when no entitlement is passed', async () => {
    const svc = new AbsenceService(prismaWith({ id: 'e1', vacationEntitlementDays: 20 }));
    await expect(svc.getVacationBalance(admin, 'e1', 2026)).resolves.toMatchObject({ totalEntitlement: 20, remaining: 13 });
  });

  it('balance falls back to 26 when the stored value is null', async () => {
    const svc = new AbsenceService(prismaWith({ id: 'e1', vacationEntitlementDays: null }));
    await expect(svc.getVacationBalance(admin, 'e1', 2026)).resolves.toMatchObject({ totalEntitlement: 26 });
  });

  it('an explicit entitlementDays argument wins over the stored value', async () => {
    const svc = new AbsenceService(prismaWith({ id: 'e1', vacationEntitlementDays: 20 }));
    await expect(svc.getVacationBalance(admin, 'e1', 2026, 26)).resolves.toMatchObject({ totalEntitlement: 26 });
  });

  it('returns null for an employee the caller cannot see', async () => {
    const svc = new AbsenceService(prismaWith(null));
    await expect(svc.getVacationBalance(member, 'e9', 2026)).resolves.toBeNull();
  });

  it('employee schemas accept 20, 26 or null and reject 25', () => {
    expect(CreateEmployeeSchema.safeParse({ firstName: 'A', lastName: 'B', vacationEntitlementDays: 20 }).success).toBe(true);
    expect(UpdateEmployeeSchema.safeParse({ vacationEntitlementDays: null }).success).toBe(true);
    expect(UpdateEmployeeSchema.safeParse({ vacationEntitlementDays: 25 }).success).toBe(false);
  });
});

describe('getAccessInfo', () => {
  const prisma = (card: unknown) => ({ employee: { findFirst: jest.fn().mockResolvedValue(card) } }) as never;

  it('admin with the card linked to them', async () => {
    const p = prisma({ id: 'e1' });
    await expect(getAccessInfo(p, admin)).resolves.toEqual({ role: 'admin', linkedEmployeeId: 'e1' });
    expect((p as any).employee.findFirst.mock.calls[0][0].where).toEqual({ AND: [admin.historyWhere, { linkedUserId: 'u1' }] });
  });

  it('member without a linked card', async () => {
    await expect(getAccessInfo(prisma(null), member)).resolves.toEqual({ role: 'member', linkedEmployeeId: null });
  });

  it('personal user (no organization) never queries links', async () => {
    const p = prisma({ id: 'x' });
    await expect(getAccessInfo(p, personal)).resolves.toEqual({ role: 'personal', linkedEmployeeId: null });
    expect((p as any).employee.findFirst).not.toHaveBeenCalled();
  });
});

describe('employee list with former employees', () => {
  const { EmployeeService } = jest.requireActual('../employee.service');
  const prisma = () => ({ employee: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) } }) as any;

  it('includeDeleted uses the history scope for an admin', async () => {
    const p = prisma();
    await new EmployeeService(p).getEmployees(admin, { includeDeleted: true });
    expect(p.employee.findMany.mock.calls[0][0].where.AND[0]).toEqual(admin.historyWhere);
  });

  it('without the flag (or for a member) deleted cards stay hidden', async () => {
    const p = prisma();
    await new EmployeeService(p).getEmployees(member, { includeDeleted: true });
    expect(p.employee.findMany.mock.calls[0][0].where.AND[0]).toEqual(member.employeeWhere);
  });
});
