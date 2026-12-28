import { Prisma, type PrismaClient, type PaymentType as ContractType } from '@prisma/client';
import { logger } from '../../utils/logger';
import { HrAdminOnlyError, HrWfirmaRecordError, type HrAccess } from './hr-access';
import { payrollCreateData, type PayrollService } from './payroll.service';
import type { PayrollCalculation } from './payroll-calculator';

/** Monthly titles; umowa o dzieło and dividends are one-off and entered individually. */
export const MONTHLY_CONTRACT_TYPES: ContractType[] = ['employment', 'mandate_contract', 'board_resolution'];

export type PayrollMonthErrorCode = 'already_saved' | 'hr_contract_not_found';

export class PayrollMonthError extends Error {
  constructor(readonly code: PayrollMonthErrorCode) {
    super(code);
    this.name = 'PayrollMonthError';
  }
}

export interface MonthRow {
  contractId: string;
  employeeId: string;
  employeeName: string;
  contractType: ContractType;
  calculation: PayrollCalculation;
}

export interface MonthSkip {
  employeeId: string;
  employeeName: string;
  contractId: string | null;
  reason: 'wfirma_record' | 'already_saved';
}

export interface BatchRow {
  contractId: string;
  bonuses?: number;
  deductions?: number;
}

function monthBounds(period: string) {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
}

const name = (e: { firstName: string; lastName: string }) => `${e.firstName} ${e.lastName}`;

/** "Calculate month": preview every monthly contract, then save the chosen rows all or nothing. */
export class PayrollMonthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly payroll: PayrollService,
  ) {}

  async preview(access: HrAccess, period: string): Promise<{ rows: MonthRow[]; skipped: MonthSkip[] }> {
    if (!access.canCreate) throw new HrAdminOnlyError();
    const { start, end } = monthBounds(period);
    const contracts = await this.prisma.employmentContract.findMany({
      where: {
        employee: access.aggregateWhere,
        status: 'active',
        type: { in: MONTHLY_CONTRACT_TYPES },
        startDate: { lte: end },
        OR: [{ endDate: null }, { endDate: { gte: start } }],
      },
      include: { employee: true },
      orderBy: [{ employee: { lastName: 'asc' } }, { startDate: 'asc' }],
    });
    const existing = await this.existing(period, contracts.map((c) => c.employeeId));

    const rows: MonthRow[] = [];
    const skipped: MonthSkip[] = [];
    for (const c of contracts) {
      const base = { employeeId: c.employeeId, employeeName: name(c.employee), contractId: c.id };
      if (existing.some((p) => p.employeeId === c.employeeId && p.source === 'wfirma')) {
        skipped.push({ ...base, reason: 'wfirma_record' });
      } else if (existing.some((p) => p.contractId === c.id)) {
        skipped.push({ ...base, reason: 'already_saved' });
      } else {
        const calculation = await this.payroll.calculatePayroll(access, c.id, period);
        rows.push({ ...base, contractType: c.type, calculation });
      }
    }
    logger.info('PayrollMonthService.preview', { userId: access.userId, period, rows: rows.length, skipped: skipped.length });
    return { rows, skipped };
  }

  async saveBatch(access: HrAccess, period: string, rows: BatchRow[]): Promise<{ saved: number }> {
    if (!access.canCreate) throw new HrAdminOnlyError();
    const contracts = [];
    for (const r of rows) {
      const c = await this.prisma.employmentContract.findFirst({
        where: { id: r.contractId, employee: access.aggregateWhere },
        include: { employee: true },
      });
      if (!c) throw new PayrollMonthError('hr_contract_not_found');
      if (!access.canWrite(c.employee)) throw new HrAdminOnlyError();
      contracts.push(c);
    }
    const existing = await this.existing(period, contracts.map((c) => c.employeeId));
    for (const c of contracts) {
      if (existing.some((p) => p.employeeId === c.employeeId && p.source === 'wfirma')) throw new HrWfirmaRecordError();
      if (existing.some((p) => p.contractId === c.id)) throw new PayrollMonthError('already_saved');
    }

    // Year-to-date inputs come from earlier months only, so rows of this month do not affect each other.
    const data: Prisma.PayrollRecordUncheckedCreateInput[] = [];
    for (const [i, c] of contracts.entries()) {
      const { bonuses = 0, deductions = 0 } = rows[i];
      const calculation = await this.payroll.calculatePayroll(access, c.id, period, bonuses, deductions);
      data.push(payrollCreateData(c, period, bonuses, deductions, calculation));
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // An import may have committed since the pre-check: wFirma still wins.
        const imported = await tx.payrollRecord.findFirst({
          where: { period, source: 'wfirma', employeeId: { in: [...new Set(data.map((d) => d.employeeId))] } },
          select: { id: true },
        });
        if (imported) throw new HrWfirmaRecordError();
        for (const d of data) await tx.payrollRecord.create({ data: d });
      }, { timeout: 60_000, maxWait: 10_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new PayrollMonthError('already_saved');
      }
      throw error;
    }
    logger.info('PayrollMonthService.saveBatch', { userId: access.userId, period, saved: data.length });
    return { saved: data.length };
  }

  private existing(period: string, employeeIds: string[]) {
    if (!employeeIds.length) return Promise.resolve([]);
    return this.prisma.payrollRecord.findMany({
      where: { period, employeeId: { in: [...new Set(employeeIds)] } },
      select: { employeeId: true, contractId: true, source: true },
    });
  }
}
