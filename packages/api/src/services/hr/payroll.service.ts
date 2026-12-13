import { PrismaClient, Prisma } from '@prisma/client';
import { redactEmployerCost } from './payroll-redaction';
import { logger } from '../../utils/logger';
import { getTaxConfig } from './tax-config';
import {
  calculateEmploymentPayroll,
  calculateMandatePayroll,
  calculateWorkContractPayroll,
  calculateBoardResolutionPayroll,
  calculateDividendPayroll,
  PayrollCalculation,
} from './payroll-calculator';
import type { PayrollFilters } from '../../types/hr.types';
import { HrAdminOnlyError, HrWfirmaRecordError, type HrAccess } from './hr-access';

/** Row data of our calculated payroll record (shared by a single save and the month batch). */
/** Payroll the caller may reach by id or in the chat: organization history (former employees too) plus visible cards. */
function payrollReadScope(access: HrAccess): Prisma.EmployeeWhereInput {
  return { OR: [access.historyWhere, access.employeeWhere] };
}

export function payrollCreateData(
  contract: { id: string; employeeId: string },
  period: string,
  bonuses: number,
  deductions: number,
  calculation: PayrollCalculation,
): Prisma.PayrollRecordUncheckedCreateInput {
  return {
    employeeId: contract.employeeId,
    contractId: contract.id,
    period,
    grossAmount: calculation.gross,
    bonuses,
    deductions,
    zusEmerytalne: calculation.zusEmployee.emerytalne,
    zusRentowe: calculation.zusEmployee.rentowe,
    zusChorobowe: calculation.zusEmployee.chorobowe,
    zusZdrowotne: calculation.zusEmployee.zdrowotne,
    zusEmerytalneEmployer: calculation.zusEmployer.emerytalne,
    zusRentoweEmployer: calculation.zusEmployer.rentowe,
    zusWypadkowe: calculation.zusEmployer.wypadkowe,
    zusFP: calculation.zusEmployer.fp,
    zusFGSP: calculation.zusEmployer.fgsp,
    taxBase: calculation.taxBase,
    incomeTax: calculation.incomeTax,
    netAmount: calculation.net,
    totalEmployerCost: calculation.totalEmployerCost,
  };
}

export class PayrollService {
  constructor(private readonly prisma: PrismaClient) {}

  async calculatePayroll(
    access: HrAccess,
    contractId: string,
    period: string,
    bonuses: number = 0,
    deductions: number = 0,
  ): Promise<PayrollCalculation> {
    logger.info('PayrollService.calculatePayroll', { userId: access.userId, contractId, period, bonuses, deductions });

    const contract = await this.prisma.employmentContract.findFirst({
      where: { id: contractId, employee: access.employeeWhere },
      include: { employee: true },
    });

    if (!contract) {
      throw new Error(`Contract ${contractId} not found or does not belong to user`);
    }
    // A calculation shows employer cost: only those who can write the record may run it.
    if (!access.canWrite(contract.employee)) throw new HrAdminOnlyError();

    const grossAmount = Number(contract.baseSalaryGross) + bonuses - deductions;
    const config = getTaxConfig(Number(period.substring(0, 4)));
    const costRate = contract.costDeductionRate ? Number(contract.costDeductionRate) / 100 : 0.20;
    const pit2 = contract.pit2Filed ?? true;

    switch (contract.type) {
      case 'employment': {
        const ytd = await this.getYtd(contract.employeeId, period);
        return calculateEmploymentPayroll(grossAmount, config, ytd.income, { ytdTaxBase: ytd.taxBase, pit2 });
      }
      case 'mandate_contract': {
        const ytd = await this.getYtd(contract.employeeId, period);
        return calculateMandatePayroll(grossAmount, config, costRate, { pit2, ytdIncome: ytd.income });
      }
      case 'work_contract':
        return calculateWorkContractPayroll(grossAmount, config, costRate, { pit2 });
      case 'board_resolution':
        return calculateBoardResolutionPayroll(grossAmount, config, { pit2 });
      case 'dividend':
        return calculateDividendPayroll(grossAmount, config);
      default:
        throw new Error(`Unsupported contract type: ${contract.type}`);
    }
  }

  async savePayrollRecord(
    access: HrAccess,
    contractId: string,
    period: string,
    bonuses: number = 0,
    deductions: number = 0,
  ) {
    logger.info('PayrollService.savePayrollRecord', { userId: access.userId, contractId, period });

    const contract = await this.prisma.employmentContract.findFirst({
      where: { id: contractId, employee: access.employeeWhere },
      include: { employee: true },
    });

    if (!contract) {
      throw new Error(`Contract ${contractId} not found or does not belong to user`);
    }

    if (!access.canWrite(contract.employee)) throw new HrAdminOnlyError();

    // wFirma wins: our calculator never adds a second record for a month imported from wFirma.
    const imported = await this.prisma.payrollRecord.findFirst({
      where: { employeeId: contract.employeeId, period, source: 'wfirma' },
    });
    if (imported) throw new HrWfirmaRecordError();

    const calculation = await this.calculatePayroll(access, contractId, period, bonuses, deductions);

    return this.prisma.payrollRecord.create({
      data: payrollCreateData(contract, period, bonuses, deductions, calculation),
      include: { employee: true, contract: true },
    });
  }

  async getPayrollRecords(access: HrAccess, filters?: Partial<PayrollFilters>) {
    logger.info('PayrollService.getPayrollRecords', { userId: access.userId, filters });

    const {
      employeeId,
      contractId,
      period,
      periodFrom,
      periodTo,
      isPaid,
      limit = 20,
      offset = 0,
      sortBy = 'period',
      sortOrder = 'desc',
    } = filters ?? {};

    // History scope: payroll of former (deleted) employees stays visible, also on a member's own payslips.
    // The chat also keeps an org user's personal records; /hr shows the organization only.
    const where: Prisma.PayrollRecordWhereInput = {
      employee: filters?.scope === 'hr' ? access.historyWhere : payrollReadScope(access),
    };

    if (employeeId) where.employeeId = employeeId;
    if (contractId) where.contractId = contractId;

    if (period) {
      where.period = period;
    } else if (periodFrom || periodTo) {
      where.period = {
        ...(periodFrom ? { gte: periodFrom } : {}),
        ...(periodTo ? { lte: periodTo } : {}),
      };
    }

    if (isPaid === true) {
      where.paidAt = { not: null };
    } else if (isPaid === false) {
      where.paidAt = null;
    }

    const [data, total] = await Promise.all([
      this.prisma.payrollRecord.findMany({
        where,
        include: { employee: true, contract: true },
        orderBy: { [sortBy]: sortOrder },
        skip: offset,
        take: limit,
      }),
      this.prisma.payrollRecord.count({ where }),
    ]);

    return { data: data.map((r) => redactEmployerCost(r, access)), total, limit, offset };
  }

  /** Marks a payroll record as paid (paidAt, default now) or unpaid. Null when it is not the user's. */
  async markPayrollPaid(access: HrAccess, id: string, paid: boolean, paidAt?: Date) {
    logger.info('PayrollService.markPayrollPaid', { userId: access.userId, id, paid });

    const existing = await this.prisma.payrollRecord.findFirst({
      where: { id, employee: payrollReadScope(access) },
      include: { employee: { select: { userId: true, organizationId: true } } },
    });
    if (!existing) return null;
    if (!access.canWrite(existing.employee)) throw new HrAdminOnlyError();

    return this.prisma.payrollRecord.update({
      where: { id },
      data: { paidAt: paid ? (paidAt ?? new Date()) : null },
      include: { employee: true, contract: true },
    });
  }

  async deletePayrollRecord(access: HrAccess, id: string) {
    logger.info('PayrollService.deletePayrollRecord', { userId: access.userId, id });

    const existing = await this.prisma.payrollRecord.findFirst({
      where: { id, employee: payrollReadScope(access) },
      include: { employee: { select: { userId: true, organizationId: true } } },
    });
    if (!existing) return null;
    if (!access.canWrite(existing.employee)) throw new HrAdminOnlyError();
    if (existing.source === 'wfirma') throw new HrWfirmaRecordError();

    await this.prisma.payrollRecord.delete({ where: { id } });
    return { success: true, id };
  }

  /** Gross income and tax base of this employee earlier in the period year (for the ZUS cap and the 32% bracket). */
  private async getYtd(employeeId: string, period: string): Promise<{ income: number; taxBase: number }> {
    const year = period.substring(0, 4);
    const periodStart = `${year}-01`;

    const earlier = { employeeId, period: { gte: periodStart, lt: period } };

    // ZUS cap: bases of the titles that pay social contributions (employment, mandate).
    // 32% bracket: employment income at this payer only (art. 32).
    // Rows imported from wFirma carry no tax base: estimate it as gross minus the employee ZUS total.
    const [zus, tax, imported] = await Promise.all([
      this.prisma.payrollRecord.aggregate({
        where: { ...earlier, contract: { type: { in: ['employment', 'mandate_contract'] } } },
        _sum: { grossAmount: true },
      }),
      this.prisma.payrollRecord.aggregate({
        where: { ...earlier, source: 'calculated', contract: { type: { in: ['employment'] } } },
        _sum: { taxBase: true },
      }),
      this.prisma.payrollRecord.findMany({
        where: { ...earlier, source: 'wfirma', contract: { type: { in: ['employment'] } } },
        select: { grossAmount: true, zusEmployeeTotal: true, taxBase: true },
      }),
    ]);

    const importedTaxBase = imported.reduce(
      (sum, r) => sum + (r.taxBase != null ? Number(r.taxBase) : Number(r.grossAmount) - Number(r.zusEmployeeTotal ?? 0)),
      0,
    );
    const taxBase = Math.round((Number(tax._sum.taxBase ?? 0) + importedTaxBase) * 100) / 100;

    return { income: Number(zus._sum.grossAmount ?? 0), taxBase };
  }
}
