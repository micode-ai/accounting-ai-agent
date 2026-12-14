/**
 * Who may see and change HR data.
 *
 * - No active organization: the user's own personal records (organizationId null), full control.
 * - Organization admin: every record of the organization plus their own personal ones; full control.
 * - Organization member: the organization employee card linked to them (read-only) plus their own
 *   personal records (full control).
 *
 * Every HR read filters employees with `employeeWhere`; every write checks `canWrite(employee)`.
 * Company figures (summary, salary totals) use `aggregateWhere`, which never mixes personal records
 * into organization totals.
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import { resolveDataScope, type DataScope } from '../scope';

export interface HrAccess {
  userId: string;
  organizationId: string | null;
  isOrgAdmin: boolean;
  employeeWhere: Prisma.EmployeeWhereInput;
  aggregateWhere: Prisma.EmployeeWhereInput;
  /** Like aggregateWhere but keeps deleted employees: past payroll still counts in yearly totals. */
  historyWhere: Prisma.EmployeeWhereInput;
  /** Like employeeWhere but keeps deleted employees: every card whose payslip the caller may read (personal ones included). */
  visibleHistoryWhere: Prisma.EmployeeWhereInput;
  canCreate: boolean;
  createData: { userId: string; organizationId: string | null };
  canWrite(employee: { userId: string | null; organizationId: string | null }): boolean;
}

export class HrAdminOnlyError extends Error {
  readonly code = 'hr_admin_only';
  constructor() {
    super('Only the organization admin can change HR data');
    this.name = 'HrAdminOnlyError';
  }
}

/** A record imported from wFirma is read-only, and our calculation cannot overwrite its month. */
export class HrWfirmaRecordError extends Error {
  readonly code = 'hr_wfirma_record';
  constructor() {
    super('This record comes from wFirma and cannot be changed here');
    this.name = 'HrWfirmaRecordError';
  }
}

export type HrLinkErrorCode = 'hr_link_taken' | 'hr_link_invalid' | 'hr_no_organization';

export class HrLinkError extends Error {
  constructor(readonly code: HrLinkErrorCode) {
    super(code);
    this.name = 'HrLinkError';
  }
}

export function buildHrAccess(userId: string, scope: DataScope): HrAccess {
  const personal: Prisma.EmployeeWhereInput = { userId, organizationId: null };
  const ownsPersonal = (e: { userId: string | null; organizationId: string | null }) =>
    e.organizationId === null && e.userId === userId;

  if (scope.type !== 'organization') {
    return {
      userId,
      organizationId: null,
      isOrgAdmin: false,
      employeeWhere: { deletedAt: null, ...personal },
      aggregateWhere: { deletedAt: null, ...personal },
      historyWhere: { ...personal },
      visibleHistoryWhere: { ...personal },
      canCreate: true,
      createData: { userId, organizationId: null },
      canWrite: ownsPersonal,
    };
  }

  const orgId = scope.id;
  if (scope.isOrgAdmin) {
    return {
      userId,
      organizationId: orgId,
      isOrgAdmin: true,
      employeeWhere: { deletedAt: null, OR: [{ organizationId: orgId }, personal] },
      aggregateWhere: { deletedAt: null, organizationId: orgId },
      historyWhere: { organizationId: orgId },
      visibleHistoryWhere: { OR: [{ organizationId: orgId }, personal] },
      canCreate: true,
      createData: { userId, organizationId: orgId },
      canWrite: (e) => e.organizationId === orgId || ownsPersonal(e),
    };
  }

  return {
    userId,
    organizationId: orgId,
    isOrgAdmin: false,
    employeeWhere: { deletedAt: null, OR: [{ organizationId: orgId, linkedUserId: userId }, personal] },
    aggregateWhere: { deletedAt: null, organizationId: orgId, linkedUserId: userId },
    historyWhere: { organizationId: orgId, linkedUserId: userId },
    visibleHistoryWhere: { OR: [{ organizationId: orgId, linkedUserId: userId }, personal] },
    canCreate: false,
    createData: { userId, organizationId: orgId },
    canWrite: ownsPersonal,
  };
}

export async function resolveHrAccess(prisma: PrismaClient, userId: string): Promise<HrAccess> {
  return buildHrAccess(userId, await resolveDataScope(prisma, userId));
}
