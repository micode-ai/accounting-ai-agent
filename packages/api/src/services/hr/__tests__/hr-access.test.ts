import type { PrismaClient } from '@prisma/client';
import { buildHrAccess, resolveHrAccess, HrAdminOnlyError, HrLinkError } from '../hr-access';

describe('buildHrAccess', () => {
  it('without an organization: own personal records only, full control', () => {
    const a = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });
    expect(a.organizationId).toBeNull();
    expect(a.isOrgAdmin).toBe(false);
    expect(a.employeeWhere).toEqual({ deletedAt: null, userId: 'u1', organizationId: null });
    expect(a.aggregateWhere).toEqual({ deletedAt: null, userId: 'u1', organizationId: null });
    expect(a.historyWhere).toEqual({ userId: 'u1', organizationId: null });
    expect(a.canCreate).toBe(true);
    expect(a.createData).toEqual({ userId: 'u1', organizationId: null });
    expect(a.canWrite({ userId: 'u1', organizationId: null })).toBe(true);
    expect(a.canWrite({ userId: 'u2', organizationId: null })).toBe(false);
  });

  it('organization admin: all organization records plus own personal ones', () => {
    const a = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
    expect(a.organizationId).toBe('o1');
    expect(a.employeeWhere).toEqual({
      deletedAt: null,
      OR: [{ organizationId: 'o1' }, { userId: 'u1', organizationId: null }],
    });
    expect(a.aggregateWhere).toEqual({ deletedAt: null, organizationId: 'o1' });
    // payroll history keeps employees deleted later in the year
    expect(a.historyWhere).toEqual({ organizationId: 'o1' });
    expect(a.canCreate).toBe(true);
    expect(a.createData).toEqual({ userId: 'u1', organizationId: 'o1' });
    expect(a.canWrite({ userId: 'u9', organizationId: 'o1' })).toBe(true);
    expect(a.canWrite({ userId: 'u9', organizationId: 'o2' })).toBe(false);
    expect(a.canWrite({ userId: 'u1', organizationId: null })).toBe(true);
  });

  it('organization member: linked card plus own personal records; organization records read-only', () => {
    const a = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: false });
    expect(a.employeeWhere).toEqual({
      deletedAt: null,
      OR: [{ organizationId: 'o1', linkedUserId: 'u1' }, { userId: 'u1', organizationId: null }],
    });
    expect(a.aggregateWhere).toEqual({ deletedAt: null, organizationId: 'o1', linkedUserId: 'u1' });
    expect(a.historyWhere).toEqual({ organizationId: 'o1', linkedUserId: 'u1' });
    expect(a.canCreate).toBe(false);
    expect(a.canWrite({ userId: 'u1', organizationId: 'o1' })).toBe(false);
    expect(a.canWrite({ userId: 'u1', organizationId: null })).toBe(true);
  });
});

describe('resolveHrAccess', () => {
  const prismaWith = (user: unknown) =>
    ({ user: { findUnique: jest.fn().mockResolvedValue(user) } }) as unknown as PrismaClient;

  it('a user whose membership is not active is treated as having no organization', async () => {
    const a = await resolveHrAccess(
      prismaWith({ organizationId: 'o1', orgMembershipStatus: 'pending', orgRole: 'admin' }),
      'u1',
    );
    expect(a.organizationId).toBeNull();
    expect(a.employeeWhere).toEqual({ deletedAt: null, userId: 'u1', organizationId: null });
  });

  it('an active admin gets organization access', async () => {
    const a = await resolveHrAccess(
      prismaWith({ organizationId: 'o1', orgMembershipStatus: 'active', orgRole: 'admin' }),
      'u1',
    );
    expect(a.isOrgAdmin).toBe(true);
    expect(a.aggregateWhere).toEqual({ deletedAt: null, organizationId: 'o1' });
  });
});

describe('errors', () => {
  it('carry stable codes', () => {
    expect(new HrAdminOnlyError().code).toBe('hr_admin_only');
    expect(new HrLinkError('hr_link_taken').code).toBe('hr_link_taken');
    expect(new HrLinkError('hr_link_invalid')).toBeInstanceOf(Error);
  });
});
