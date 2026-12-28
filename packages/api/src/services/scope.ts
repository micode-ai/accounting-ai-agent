import type { PrismaClient } from '@prisma/client';

export type DataScope = { type: 'user' | 'organization'; id: string; isOrgAdmin: boolean };

/**
 * Where a user's shared data lives: the organization when membership is active,
 * otherwise the user's own scope.
 */
export async function resolveDataScope(prisma: PrismaClient, userId: string): Promise<DataScope> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { organizationId: true, orgMembershipStatus: true, orgRole: true },
  });
  if (user?.organizationId && user.orgMembershipStatus === 'active') {
    return { type: 'organization', id: user.organizationId, isOrgAdmin: user.orgRole === 'admin' };
  }
  return { type: 'user', id: userId, isOrgAdmin: false };
}
