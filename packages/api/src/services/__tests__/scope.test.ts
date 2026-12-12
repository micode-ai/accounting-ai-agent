import { resolveDataScope } from '../scope';

const U = '11111111-1111-1111-1111-111111111111';
const ORG = '22222222-2222-2222-2222-222222222222';

function prismaWith(user: unknown): any {
  return { user: { findUnique: jest.fn().mockResolvedValue(user) } };
}

describe('resolveDataScope', () => {
  it('returns organization scope for an active member', async () => {
    const prisma = prismaWith({ organizationId: ORG, orgMembershipStatus: 'active', orgRole: 'member' });
    await expect(resolveDataScope(prisma, U)).resolves.toEqual({ type: 'organization', id: ORG, isOrgAdmin: false });
  });

  it('flags an active org admin', async () => {
    const prisma = prismaWith({ organizationId: ORG, orgMembershipStatus: 'active', orgRole: 'admin' });
    await expect(resolveDataScope(prisma, U)).resolves.toEqual({ type: 'organization', id: ORG, isOrgAdmin: true });
  });

  it('falls back to user scope for a pending member', async () => {
    const prisma = prismaWith({ organizationId: ORG, orgMembershipStatus: 'pending', orgRole: 'admin' });
    await expect(resolveDataScope(prisma, U)).resolves.toEqual({ type: 'user', id: U, isOrgAdmin: false });
  });

  it('falls back to user scope without an organization', async () => {
    const prisma = prismaWith({ organizationId: null, orgMembershipStatus: 'active', orgRole: 'member' });
    await expect(resolveDataScope(prisma, U)).resolves.toEqual({ type: 'user', id: U, isOrgAdmin: false });
  });

  it('falls back to user scope when the user row is missing', async () => {
    await expect(resolveDataScope(prismaWith(null), U)).resolves.toEqual({ type: 'user', id: U, isOrgAdmin: false });
  });
});
