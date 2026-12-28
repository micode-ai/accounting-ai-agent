const mockPrisma = {
  organization: { findUnique: jest.fn() },
  user: { findUnique: jest.fn(), count: jest.fn(), update: jest.fn().mockResolvedValue({}) },
  employee: { count: jest.fn().mockResolvedValue(0), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  hrImport: { count: jest.fn().mockResolvedValue(0), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  hrCheckState: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
};
jest.mock('../../lib/prisma', () => ({ prisma: mockPrisma }));

import { OrganizationService } from '../organization.service';

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.employee.count.mockResolvedValue(0);
  mockPrisma.hrImport.count.mockResolvedValue(0);
});

describe('organization HR data when the organization empties', () => {
  it('an orphaned organization that still holds HR records is not handed over as admin', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ id: 'o1', name: 'ACME', nameNorm: 'acme' });
    mockPrisma.user.count.mockResolvedValue(0);
    mockPrisma.employee.count.mockResolvedValue(3);

    await new OrganizationService().findOrCreateByName('ACME', 'stranger');

    const data = mockPrisma.user.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ organizationId: 'o1', orgRole: 'member', orgMembershipStatus: 'pending' });
    expect(mockPrisma.employee.count).toHaveBeenCalledWith({ where: { organizationId: 'o1' } });
  });

  it('an orphaned organization without HR records is still claimed as admin', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ id: 'o1', name: 'ACME', nameNorm: 'acme' });
    mockPrisma.user.count.mockResolvedValue(0);

    await new OrganizationService().findOrCreateByName('ACME', 'u2');

    expect(mockPrisma.user.update.mock.calls[0][0].data).toMatchObject({ orgRole: 'admin', orgMembershipStatus: 'active' });
  });

  it('the last admin leaving takes the organization HR records back as personal records', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ organizationId: 'o1', orgRole: 'admin' });
    mockPrisma.user.count.mockResolvedValue(0); // admins counted 0 others / members 0

    await new OrganizationService().leaveOrganization('u1');

    expect(mockPrisma.employee.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'o1' },
      data: { organizationId: null, userId: 'u1', linkedUserId: null },
    });
  });

  it('an orphaned organization holding only HR imports is not handed over as admin either', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ id: 'o1', name: 'ACME', nameNorm: 'acme' });
    mockPrisma.user.count.mockResolvedValue(0);
    mockPrisma.hrImport.count.mockResolvedValue(1);

    await new OrganizationService().findOrCreateByName('ACME', 'stranger');

    expect(mockPrisma.user.update.mock.calls[0][0].data).toMatchObject({ orgRole: 'member', orgMembershipStatus: 'pending' });
  });

  it('the last admin leaving also takes the imports back and drops the organization check marks', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ organizationId: 'o1', orgRole: 'admin' });
    mockPrisma.user.count.mockResolvedValue(0);

    await new OrganizationService().leaveOrganization('u1');

    expect(mockPrisma.hrImport.updateMany).toHaveBeenCalledWith({ where: { organizationId: 'o1' }, data: { organizationId: null, userId: 'u1' } });
    expect(mockPrisma.hrCheckState.deleteMany).toHaveBeenCalledWith({ where: { scopeType: 'organization', scopeId: 'o1' } });
  });

  it('a member leaving an organization that keeps members does not move HR records', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ organizationId: 'o1', orgRole: 'member' });
    mockPrisma.user.count.mockResolvedValue(2);

    await new OrganizationService().leaveOrganization('u3');

    expect(mockPrisma.employee.updateMany).not.toHaveBeenCalled();
  });
});
