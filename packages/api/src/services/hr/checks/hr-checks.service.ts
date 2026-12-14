/**
 * HR payroll checks for the admin: loads the /hr scope, runs the pure detector and applies
 * the admin's dismissals and reconciliation mutes stored in HrCheckState.
 */

import type { Prisma, PrismaClient, ReminderScopeType } from '@prisma/client';
import { logger } from '../../../utils/logger';
import { HrAdminOnlyError, type HrAccess } from '../hr-access';
import { detectChecks } from './detector';
import type { CheckSnapshot, HrCheckItem, PayrollChange } from './types';

export interface HrChecksResult {
  items: HrCheckItem[];
  counts: { urgent: number; normal: number };
  muted: { employeeId: string; name: string }[];
}

export type HrChecksErrorCode = 'hr_check_invalid_key' | 'hr_employee_not_found';

export class HrChecksError extends Error {
  constructor(readonly code: HrChecksErrorCode) {
    super(code);
    this.name = 'HrChecksError';
  }
}

/** Check keys: a type, then uuid or YYYY-MM segments (see the plan's key table). */
export const CHECK_KEY_RE = /^[a-z_]+(?::(?:[0-9a-f-]{36}|\d{4}-\d{2}))+$/;
const MUTE_PREFIX = 'mute:reconciliation:';
const NOTIFY_TYPES = new Set(['unpaid_stale']);

/** Checks are for whoever runs the payroll: the organization admin, or the owner of personal records. */
export function isChecksAdmin(access: HrAccess): boolean {
  return access.organizationId === null || access.isOrgAdmin;
}

type Scope = { scopeType: ReminderScopeType; scopeId: string };
type StateRow = { itemKey: string; dismissedAt: Date | null; notifiedAt: Date | null };
const num = (v: Prisma.Decimal | number | null) => (v == null ? null : Number(v));

export class HrChecksService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(access: HrAccess): Promise<HrChecksResult> {
    const { items, states, snapshot } = await this.compute(access);
    const dismissed = new Set(states.filter((s) => s.dismissedAt).map((s) => s.itemKey));
    const open = items.filter((i) => !dismissed.has(i.key));
    const names = new Map(snapshot.employees.map((e) => [e.id, `${e.firstName} ${e.lastName}`.trim()]));
    const muted = snapshot.mutedEmployeeIds
      .filter((id) => names.has(id))
      .map((employeeId) => ({ employeeId, name: names.get(employeeId) as string }));
    const urgent = open.filter((i) => i.severity === 'urgent').length;
    logger.info('HrChecksService.list', { userId: access.userId, urgent, normal: open.length - urgent });
    return { items: open, counts: { urgent, normal: open.length - urgent }, muted };
  }

  async dismiss(access: HrAccess, key: string): Promise<void> {
    const scope = this.scope(access);
    checkKey(key);
    const data = { dismissedAt: this.now(), dismissedBy: access.userId };
    await this.prisma.hrCheckState.upsert({
      where: { scopeType_scopeId_itemKey: { ...scope, itemKey: key } },
      create: { ...scope, itemKey: key, ...data },
      update: data,
    });
  }

  async undismiss(access: HrAccess, key: string): Promise<void> {
    const scope = this.scope(access);
    checkKey(key);
    await this.prisma.hrCheckState.updateMany({
      where: { ...scope, itemKey: key },
      data: { dismissedAt: null, dismissedBy: null },
    });
  }

  async mute(access: HrAccess, employeeId: string): Promise<void> {
    const scope = this.scope(access);
    const employee = await this.prisma.employee.findFirst({ where: { AND: [access.historyWhere, { id: employeeId }] }, select: { id: true } });
    if (!employee) throw new HrChecksError('hr_employee_not_found');
    const data = { dismissedAt: this.now(), dismissedBy: access.userId };
    await this.prisma.hrCheckState.upsert({
      where: { scopeType_scopeId_itemKey: { ...scope, itemKey: MUTE_PREFIX + employeeId } },
      create: { ...scope, itemKey: MUTE_PREFIX + employeeId, ...data },
      update: data,
    });
  }

  async unmute(access: HrAccess, employeeId: string): Promise<void> {
    const scope = this.scope(access);
    await this.prisma.hrCheckState.deleteMany({ where: { ...scope, itemKey: MUTE_PREFIX + employeeId } });
  }

  /** Items to send: urgent ones and the stale-payout nudge, not dismissed and not sent before. */
  async pendingNotifications(access: HrAccess): Promise<HrCheckItem[]> {
    const { items, states } = await this.compute(access);
    const done = new Set(states.filter((s) => s.dismissedAt || s.notifiedAt).map((s) => s.itemKey));
    return items.filter((i) => (i.severity === 'urgent' || NOTIFY_TYPES.has(i.type)) && !done.has(i.key));
  }

  async markNotified(access: HrAccess, keys: string[]): Promise<void> {
    const scope = this.scope(access);
    const notifiedAt = this.now();
    for (const itemKey of keys) {
      await this.prisma.hrCheckState.upsert({
        where: { scopeType_scopeId_itemKey: { ...scope, itemKey } },
        create: { ...scope, itemKey, notifiedAt },
        update: { notifiedAt },
      });
    }
  }

  private scope(access: HrAccess): Scope {
    if (!isChecksAdmin(access)) throw new HrAdminOnlyError();
    return access.organizationId
      ? { scopeType: 'organization', scopeId: access.organizationId }
      : { scopeType: 'user', scopeId: access.userId };
  }

  private async compute(access: HrAccess): Promise<{ items: HrCheckItem[]; states: StateRow[]; snapshot: CheckSnapshot }> {
    const scope = this.scope(access);
    const states: StateRow[] = await this.prisma.hrCheckState.findMany({
      where: scope,
      select: { itemKey: true, dismissedAt: true, notifiedAt: true },
    });
    const snapshot = await this.loadSnapshot(access, states);
    return { items: detectChecks(snapshot), states, snapshot };
  }

  private async loadSnapshot(access: HrAccess, states: StateRow[]): Promise<CheckSnapshot> {
    const employees = await this.prisma.employee.findMany({
      where: access.historyWhere,
      select: { id: true, firstName: true, lastName: true, deletedAt: true },
    });
    const ids = employees.map((e) => e.id);
    const importWhere: Prisma.HrImportWhereInput = access.organizationId
      ? { organizationId: access.organizationId }
      : { userId: access.userId, organizationId: null };
    const [contracts, payrolls, absences, imports] = await Promise.all([
      this.prisma.employmentContract.findMany({
        where: { employeeId: { in: ids } },
        select: { id: true, employeeId: true, type: true, status: true, startDate: true, endDate: true, costDeductionRate: true, pit2Filed: true, updatedAt: true },
      }),
      this.prisma.payrollRecord.findMany({
        where: { employeeId: { in: ids } },
        select: {
          id: true, employeeId: true, contractId: true, period: true, source: true, externalList: true, grossAmount: true,
          bonuses: true, netAmount: true, incomeTax: true, zusEmployeeTotal: true, zusEmployerTotal: true, taxBase: true,
          paidAt: true, createdAt: true,
        },
      }),
      this.prisma.absence.findMany({
        where: { employeeId: { in: ids }, type: { in: ['sick_leave', 'maternity'] } },
        select: { employeeId: true, type: true, startDate: true, endDate: true },
      }),
      this.prisma.hrImport.findMany({
        where: importWhere,
        select: { id: true, kind: true, status: true, createdAt: true, periods: true, summary: true, changes: true },
      }),
    ]);

    return {
      today: this.now(),
      employees: employees.map((e) => ({ id: e.id, firstName: e.firstName, lastName: e.lastName, deleted: e.deletedAt != null })),
      contracts: contracts.map((c) => ({ ...c, costDeductionRate: num(c.costDeductionRate) })),
      payrolls: payrolls.map((p) => ({
        ...p,
        grossAmount: Number(p.grossAmount), bonuses: Number(p.bonuses), netAmount: Number(p.netAmount),
        incomeTax: num(p.incomeTax), zusEmployeeTotal: num(p.zusEmployeeTotal), zusEmployerTotal: num(p.zusEmployerTotal),
        taxBase: num(p.taxBase),
      })),
      absences,
      imports: imports.map((i) => ({
        id: i.id, kind: i.kind, status: i.status, createdAt: i.createdAt, periods: i.periods ?? [],
        held: Number((i.summary as { held?: number } | null)?.held ?? 0),
        changes: (i.changes as unknown as PayrollChange[] | null) ?? [],
      })),
      mutedEmployeeIds: states.filter((s) => s.itemKey.startsWith(MUTE_PREFIX) && s.dismissedAt).map((s) => s.itemKey.slice(MUTE_PREFIX.length)),
    };
  }
}

function checkKey(key: string): void {
  if (!CHECK_KEY_RE.test(key) || key.startsWith('mute:')) throw new HrChecksError('hr_check_invalid_key');
}
