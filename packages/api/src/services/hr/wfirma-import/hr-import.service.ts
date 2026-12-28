import { Prisma, type PrismaClient } from '@prisma/client';
import { logger } from '../../../utils/logger';
import { HrAdminOnlyError, type HrAccess } from '../hr-access';
import { parseHrFile } from './parse';
import { normalizeName } from './match';
import {
  emptySummary,
  planImport,
  type ImportPlan,
  type ImportSummary,
  type PendingRow,
  type PlanOp,
  type ScopeSnapshot,
} from './planner';
import type { ContractRow, HrFileKind, ParsedHrFile, PayrollRow } from './types';
import type { PayrollChange } from '../checks/types';

export interface ImportResult {
  importId: string;
  kind: HrFileKind;
  status: 'applied' | 'needs_confirmation';
  summary: ImportSummary;
  pending: PendingRow[];
}

export interface ConfirmPayload {
  assign?: { index: number; employeeId: string }[];
  create?: number[];
  skip?: number[];
}

export type HrImportErrorCode = 'hr_import_not_found' | 'hr_import_not_pending' | 'hr_invalid_assignment';

export class HrImportError extends Error {
  constructor(readonly code: HrImportErrorCode) {
    super(code);
    this.name = 'HrImportError';
  }
}

const num = (v: Prisma.Decimal | number | null | undefined) => (v == null ? null : Number(v));

function mergeSummary(a: ImportSummary, b: ImportSummary): ImportSummary {
  const skipped = new Map(a.skipped.map((s) => [s.reason, s.count]));
  for (const s of b.skipped) skipped.set(s.reason, (skipped.get(s.reason) ?? 0) + s.count);
  return {
    created: a.created + b.created,
    cardsCreated: a.cardsCreated + b.cardsCreated,
    updated: a.updated + b.updated,
    unchanged: a.unchanged + b.unchanged,
    replacedCalculated: a.replacedCalculated + b.replacedCalculated,
    linkedContracts: a.linkedContracts + b.linkedContracts,
    skipped: [...skipped].map(([reason, count]) => ({ reason, count })),
    held: b.held,
    missingTaxZus: a.missingTaxZus || b.missingTaxZus,
  };
}

/** JSON round-trip turns dates into strings: revive the date fields of held rows. */
function revive(row: PendingRow): PendingRow {
  const d = { ...(row.data as unknown as Record<string, unknown>) };
  for (const k of ['paidDate', 'from', 'to', 'dateOfBirth']) {
    if (typeof d[k] === 'string') d[k] = new Date(d[k] as string);
  }
  return { ...row, data: d as unknown as PendingRow['data'] };
}

/** A year of payroll is thousands of writes; the 5 s interactive-transaction default is too short. */
const IMPORT_TX = { timeout: 120_000, maxWait: 10_000 };

/** wFirma gives totals only: the breakdown columns stay null ("not in the file"), never the column default 0. */
const WFIRMA_NO_BREAKDOWN = {
  taxBase: null, zusEmerytalne: null, zusRentowe: null, zusChorobowe: null, zusZdrowotne: null,
  zusEmerytalneEmployer: null, zusRentoweEmployer: null, zusWypadkowe: null, zusFP: null, zusFGSP: null,
} as const;

export class HrImportService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async importFile(access: HrAccess, buffer: Buffer, fileName: string): Promise<ImportResult> {
    // Parse first: a file that is not an HR export must reach the statement fallback even for a member.
    const parsed = await parseHrFile(buffer, fileName);
    if (!access.canCreate) throw new HrAdminOnlyError();
    const snapshot = await this.loadSnapshot(access);
    const plan = planImport(parsed, snapshot, { today: this.now() });
    const status = plan.pending.length ? 'needs_confirmation' : 'applied';

    const importId = await this.prisma.$transaction(async (tx) => {
      await this.apply(tx, plan.ops, access);
      const row = await tx.hrImport.create({
        data: {
          ...access.createData,
          kind: parsed.kind,
          fileName: fileName.slice(0, 200) || null,
          status,
          summary: plan.summary as unknown as Prisma.InputJsonValue,
          pendingRows: plan.pending.length ? (plan.pending as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          changes: plan.changes.length ? (plan.changes as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          periods: plan.periods,
        },
        select: { id: true },
      });
      return row.id;
    }, IMPORT_TX);

    logger.info('HrImportService.importFile', { userId: access.userId, kind: parsed.kind, status, ...this.counts(plan) });
    return { importId, kind: parsed.kind, status, summary: plan.summary, pending: plan.pending };
  }

  async confirm(access: HrAccess, importId: string, payload: ConfirmPayload): Promise<ImportResult> {
    if (!access.canCreate) throw new HrAdminOnlyError();
    const record = await this.prisma.hrImport.findFirst({ where: { id: importId, ...this.scopeWhere(access) } });
    if (!record) throw new HrImportError('hr_import_not_found');
    if (record.status !== 'needs_confirmation') throw new HrImportError('hr_import_not_pending');

    const pending = ((record.pendingRows as unknown as PendingRow[]) ?? []).map(revive);
    const snapshot = await this.loadSnapshot(access);
    const assign = new Map((payload.assign ?? []).map((a) => [a.index, a.employeeId]));
    for (const id of assign.values()) {
      if (!snapshot.employees.some((e) => e.id === id)) throw new HrImportError('hr_invalid_assignment');
    }
    const create = new Set(payload.create ?? []);
    const skip = new Set(payload.skip ?? []);

    const chosen = pending.filter((p) => assign.has(p.index) || create.has(p.index));
    const untouched = pending.filter((p) => !assign.has(p.index) && !create.has(p.index) && !skip.has(p.index));
    const createNames = new Set(chosen.filter((p) => create.has(p.index)).map((p) => normalizeName(p.name)));

    const kind = record.kind as HrFileKind;
    const parsed = this.parsedFromPending(kind, chosen);
    const plan: ImportPlan = chosen.length
      ? planImport(parsed, snapshot, {
          today: this.now(),
          allowCreate: (name) => createNames.has(name),
          assign,
          indexes: chosen.map((p) => p.index),
        })
      : { ops: [], summary: emptySummary(), pending: [], changes: [], periods: [] };
    const changes = [...((record.changes as unknown as PayrollChange[] | null) ?? []), ...plan.changes];
    const periods = [...new Set([...(record.periods ?? []), ...plan.periods])].sort();

    const remaining = [...untouched, ...plan.pending];
    const summary = mergeSummary(record.summary as unknown as ImportSummary, { ...plan.summary, held: remaining.length });
    const status = remaining.length ? 'needs_confirmation' : 'applied';

    await this.prisma.$transaction(async (tx) => {
      // Claim the import first: a second confirm (double click, AI retry) finds it no longer pending.
      const claimed = await tx.hrImport.updateMany({
        where: { id: record.id, status: 'needs_confirmation' },
        data: {
          status,
          summary: summary as unknown as Prisma.InputJsonValue,
          pendingRows: remaining.length ? (remaining as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          changes: changes.length ? (changes as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          periods,
        },
      });
      if (claimed.count === 0) throw new HrImportError('hr_import_not_pending');
      await this.apply(tx, plan.ops, access);
    }, IMPORT_TX);

    logger.info('HrImportService.confirm', { userId: access.userId, importId, status, ...this.counts(plan) });
    return { importId: record.id, kind, status, summary, pending: remaining };
  }

  async list(access: HrAccess, limit = 10) {
    if (!access.canCreate) throw new HrAdminOnlyError();
    const rows = await this.prisma.hrImport.findMany({
      where: this.scopeWhere(access),
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as HrFileKind,
      status: r.status as ImportResult['status'],
      fileName: r.fileName,
      summary: r.summary as unknown as ImportSummary,
      pending: ((r.pendingRows as unknown as PendingRow[]) ?? []),
      createdAt: r.createdAt,
    }));
  }

  private scopeWhere(access: HrAccess): Prisma.HrImportWhereInput {
    return access.organizationId
      ? { organizationId: access.organizationId }
      : { userId: access.userId, organizationId: null };
  }

  private counts(plan: ImportPlan) {
    const { created, cardsCreated, updated, unchanged, replacedCalculated, linkedContracts, held } = plan.summary;
    return { created, cardsCreated, updated, unchanged, replacedCalculated, linkedContracts, held };
  }

  private parsedFromPending(kind: HrFileKind, rows: PendingRow[]): ParsedHrFile {
    if (kind === 'payroll') {
      return { kind, rows: rows.map((p) => p.data as PayrollRow), hasTax: true, hasZus: true };
    }
    if (kind === 'contracts') return { kind, rows: rows.map((p) => p.data as ContractRow) };
    return {
      kind,
      rows: rows.map((p) => {
        const d = { ...(p.data as unknown as Record<string, unknown>) };
        delete d.hasPesel;
        return { ...d, pesel: null, bankAccount: null } as never;
      }),
    };
  }

  /** The caller's import scope: org cards for an admin, personal cards without an org (never mixed). */
  private async loadSnapshot(access: HrAccess): Promise<ScopeSnapshot> {
    const employees = await this.prisma.employee.findMany({
      // History scope: former (deleted) employees still match their payroll rows instead of being held as unknown.
      where: access.historyWhere,
      select: {
        id: true, firstName: true, lastName: true, pesel: true, externalSource: true, dateOfBirth: true, email: true,
        phone: true, bankAccount: true, taxOffice: true, street: true, zip: true, city: true,
      },
    });
    const ids = employees.map((e) => e.id);
    const [contracts, payrolls] = ids.length
      ? await Promise.all([
          this.prisma.employmentContract.findMany({ where: { employeeId: { in: ids } } }),
          this.prisma.payrollRecord.findMany({ where: { employeeId: { in: ids } } }),
        ])
      : [[], []];
    return {
      employees,
      contracts: contracts.map((c) => ({
        id: c.id, employeeId: c.employeeId, type: c.type, status: c.status, source: c.source,
        externalNumber: c.externalNumber, startDate: c.startDate, endDate: c.endDate,
        baseSalaryGross: Number(c.baseSalaryGross), agreedNet: num(c.agreedNet),
      })),
      payrolls: payrolls.map((p) => ({
        id: p.id, employeeId: p.employeeId, contractId: p.contractId, period: p.period, source: p.source,
        externalList: p.externalList, grossAmount: Number(p.grossAmount), netAmount: Number(p.netAmount),
        totalEmployerCost: Number(p.totalEmployerCost), bonuses: Number(p.bonuses), incomeTax: num(p.incomeTax),
        zusEmployeeTotal: num(p.zusEmployeeTotal), zusEmployerTotal: num(p.zusEmployerTotal),
        paidAmount: num(p.paidAmount), remainingAmount: num(p.remainingAmount), paidAt: p.paidAt,
      })),
    };
  }

  private async apply(tx: Prisma.TransactionClient, ops: PlanOp[], access: HrAccess) {
    for (const o of ops) {
      switch (o.op) {
        case 'createEmployee':
          await tx.employee.create({ data: { id: o.id, ...o.data, ...access.createData } });
          break;
        case 'updateEmployee':
          await tx.employee.update({ where: { id: o.id }, data: o.data });
          break;
        case 'createContract':
          await tx.employmentContract.create({ data: { id: o.id, ...o.data } });
          break;
        case 'updateContract':
          await tx.employmentContract.update({ where: { id: o.id }, data: o.data });
          break;
        case 'deletePayroll':
          await tx.payrollRecord.deleteMany({ where: { id: { in: o.ids }, source: 'calculated' } });
          break;
        case 'createPayroll':
          await tx.payrollRecord.create({ data: { id: o.id, ...o.data, ...WFIRMA_NO_BREAKDOWN } });
          break;
        case 'updatePayroll':
          await tx.payrollRecord.update({ where: { id: o.id }, data: o.data });
          break;
      }
    }
  }
}
