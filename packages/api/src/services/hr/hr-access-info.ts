import type { PrismaClient } from '@prisma/client';
import type { HrAccess } from './hr-access';

export type HrRole = 'admin' | 'member' | 'personal';

export interface HrAccessInfo {
  role: HrRole;
  /** The employee card linked to the caller (organization only), e.g. a founder paid under uchwała. */
  linkedEmployeeId: string | null;
}

/** Which /hr screen the caller gets; the server still enforces every read and write. */
export async function getAccessInfo(prisma: PrismaClient, access: HrAccess): Promise<HrAccessInfo> {
  if (!access.organizationId) return { role: 'personal', linkedEmployeeId: null };
  const card = await prisma.employee.findFirst({
    where: { AND: [access.historyWhere, { linkedUserId: access.userId }] },
    select: { id: true },
  });
  return { role: access.isOrgAdmin ? 'admin' : 'member', linkedEmployeeId: card?.id ?? null };
}
