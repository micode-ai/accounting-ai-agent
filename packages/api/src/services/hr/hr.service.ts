/**
 * HR Service - Facade for employee management, contracts, payroll, and absences.
 *
 * All domain logic lives in the four focused services; this class delegates to them
 * so that routes and AI tools need no changes.
 */

import { PrismaClient } from '@prisma/client';
import { logger } from '../../utils/logger';
import { EmployeeService } from './employee.service';
import { ContractService } from './contract.service';
import { PayrollService } from './payroll.service';
import { AbsenceService } from './absence.service';
import type {
  CreateEmployeeData,
  UpdateEmployeeData,
  EmployeeFilters,
  CreateContractData,
  UpdateContractData,
  ContractFilters,
  PayrollFilters,
  CreateAbsenceData,
  UpdateAbsenceData,
  AbsenceFilters,
} from '../../types/hr.types';
import type { PayrollCalculation } from './payroll-calculator';
import { resolveHrAccess } from './hr-access';
import { PayslipService, type EmployerInfo, type PayslipFile } from './payslip/payslip.service';
import { findPayslips, type PayslipLookup, type PayslipQuery } from './payslip/lookup';
import { getAccessInfo, type HrAccessInfo } from './hr-access-info';
import { PayrollMonthService, type BatchRow } from './payroll-month.service';
import { HrImportService, type ConfirmPayload } from './wfirma-import/hr-import.service';
import { exportEmployeesCsv } from './wfirma-import/export';
import { HrChecksService, type HrChecksResult } from './checks/hr-checks.service';

export class HRService {
  readonly employees: EmployeeService;
  readonly contracts: ContractService;
  readonly payroll: PayrollService;
  readonly absences: AbsenceService;
  readonly imports: HrImportService;
  readonly payrollMonth: PayrollMonthService;
  readonly checks: HrChecksService;
  readonly payslips: PayslipService;

  constructor(private readonly prisma: PrismaClient) {
    this.employees = new EmployeeService(prisma);
    this.contracts = new ContractService(prisma);
    this.payroll = new PayrollService(prisma);
    this.absences = new AbsenceService(prisma);
    this.imports = new HrImportService(prisma);
    this.payrollMonth = new PayrollMonthService(prisma, this.payroll);
    this.checks = new HrChecksService(prisma);
    this.payslips = new PayslipService(prisma);
  }

  private access(userId: string) {
    return resolveHrAccess(this.prisma, userId);
  }

  /** Role and linked card of the caller, for the /hr screen. */
  async getAccessInfo(userId: string): Promise<HrAccessInfo> {
    return getAccessInfo(this.prisma, await this.access(userId));
  }

  // ------------------------------------------
  // WFIRMA IMPORT / EXPORT
  // ------------------------------------------

  async importHrFile(userId: string, buffer: Buffer, fileName: string) {
    return this.imports.importFile(await this.access(userId), buffer, fileName);
  }

  async confirmHrImport(userId: string, importId: string, payload: ConfirmPayload) {
    return this.imports.confirm(await this.access(userId), importId, payload);
  }

  async listHrImports(userId: string, limit?: number) {
    return this.imports.list(await this.access(userId), limit);
  }

  // ------------------------------------------
  // PAYROLL CHECKS (admin only)
  // ------------------------------------------

  async listHrChecks(userId: string): Promise<HrChecksResult> {
    return this.checks.list(await this.access(userId));
  }

  async dismissHrCheck(userId: string, key: string): Promise<void> {
    return this.checks.dismiss(await this.access(userId), key);
  }

  async undismissHrCheck(userId: string, key: string): Promise<void> {
    return this.checks.undismiss(await this.access(userId), key);
  }

  async muteHrReconciliation(userId: string, employeeId: string): Promise<void> {
    return this.checks.mute(await this.access(userId), employeeId);
  }

  async unmuteHrReconciliation(userId: string, employeeId: string): Promise<void> {
    return this.checks.unmute(await this.access(userId), employeeId);
  }

  // ------------------------------------------
  // PAYSLIPS (PDF) and the employer printed on them
  // ------------------------------------------

  async downloadPayslip(userId: string, id: string): Promise<PayslipFile> {
    return this.payslips.single(await this.access(userId), id);
  }

  /** Which payslip(s) a chat request means; ids and periods only. */
  async findPayslips(userId: string, query: PayslipQuery): Promise<PayslipLookup> {
    return findPayslips(this.prisma, await this.access(userId), query);
  }

  async downloadMonthPayslips(userId: string, period: string): Promise<PayslipFile> {
    return this.payslips.month(await this.access(userId), period);
  }

  async getEmployer(userId: string): Promise<EmployerInfo> {
    return this.payslips.getEmployer(await this.access(userId));
  }

  async setEmployerNip(userId: string, nip: string | null): Promise<EmployerInfo> {
    return this.payslips.setEmployerNip(await this.access(userId), nip);
  }

  async exportEmployeesForWfirma(userId: string) {
    return exportEmployeesCsv(await this.access(userId), this.prisma);
  }

  // ------------------------------------------
  // EMPLOYEES
  // ------------------------------------------

  async getEmployees(userId: string, filters?: Partial<EmployeeFilters>) {
    return this.employees.getEmployees(await this.access(userId), filters);
  }

  async getEmployeeById(userId: string, id: string) {
    return this.employees.getEmployeeById(await this.access(userId), id);
  }

  async createEmployee(userId: string, data: CreateEmployeeData) {
    return this.employees.createEmployee(await this.access(userId), data);
  }

  async updateEmployee(userId: string, id: string, data: UpdateEmployeeData) {
    return this.employees.updateEmployee(await this.access(userId), id, data);
  }

  async deleteEmployee(userId: string, id: string) {
    return this.employees.deleteEmployee(await this.access(userId), id);
  }

  async linkEmployee(userId: string, employeeId: string, linkedUserId: string | null) {
    return this.employees.linkEmployee(await this.access(userId), employeeId, linkedUserId);
  }

  async getLinkSuggestion(userId: string, employeeId: string) {
    return this.employees.getLinkSuggestion(await this.access(userId), employeeId);
  }

  async findOrgMemberByEmail(userId: string, email: string) {
    return this.employees.findOrgMemberByEmail(await this.access(userId), email);
  }

  // ------------------------------------------
  // CONTRACTS
  // ------------------------------------------

  async getContracts(userId: string, filters?: Partial<ContractFilters>) {
    return this.contracts.getContracts(await this.access(userId), filters);
  }

  async getContractById(userId: string, id: string) {
    return this.contracts.getContractById(await this.access(userId), id);
  }

  async createContract(userId: string, data: CreateContractData) {
    return this.contracts.createContract(await this.access(userId), data);
  }

  async updateContract(userId: string, id: string, data: UpdateContractData) {
    return this.contracts.updateContract(await this.access(userId), id, data);
  }

  async terminateContract(userId: string, id: string, endDate: Date) {
    return this.contracts.terminateContract(await this.access(userId), id, endDate);
  }

  // ------------------------------------------
  // PAYROLL
  // ------------------------------------------

  async calculatePayroll(
    userId: string,
    contractId: string,
    period: string,
    bonuses: number = 0,
    deductions: number = 0,
  ): Promise<PayrollCalculation> {
    return this.payroll.calculatePayroll(await this.access(userId), contractId, period, bonuses, deductions);
  }

  async savePayrollRecord(
    userId: string,
    contractId: string,
    period: string,
    bonuses: number = 0,
    deductions: number = 0,
  ) {
    return this.payroll.savePayrollRecord(await this.access(userId), contractId, period, bonuses, deductions);
  }

  /** Preview of the month for every monthly contract (admin). */
  async previewPayrollMonth(userId: string, period: string) {
    return this.payrollMonth.preview(await this.access(userId), period);
  }

  /** Saves the chosen month rows all or nothing (admin). */
  async savePayrollBatch(userId: string, period: string, rows: BatchRow[]) {
    return this.payrollMonth.saveBatch(await this.access(userId), period, rows);
  }

  async getPayrollRecords(userId: string, filters?: Partial<PayrollFilters>) {
    return this.payroll.getPayrollRecords(await this.access(userId), filters);
  }

  async deletePayrollRecord(userId: string, id: string) {
    return this.payroll.deletePayrollRecord(await this.access(userId), id);
  }

  async markPayrollPaid(userId: string, id: string, paid: boolean, paidAt?: Date) {
    return this.payroll.markPayrollPaid(await this.access(userId), id, paid, paidAt);
  }

  // ------------------------------------------
  // ABSENCES
  // ------------------------------------------

  async getAbsences(userId: string, filters?: Partial<AbsenceFilters>) {
    return this.absences.getAbsences(await this.access(userId), filters);
  }

  async createAbsence(userId: string, data: CreateAbsenceData) {
    return this.absences.createAbsence(await this.access(userId), data);
  }

  async updateAbsence(userId: string, id: string, data: UpdateAbsenceData) {
    return this.absences.updateAbsence(await this.access(userId), id, data);
  }

  async deleteAbsence(userId: string, id: string) {
    return this.absences.deleteAbsence(await this.access(userId), id);
  }

  async getVacationBalance(userId: string, employeeId: string, year: number, entitlementDays?: number) {
    return this.absences.getVacationBalance(await this.access(userId), employeeId, year, entitlementDays);
  }

  // ------------------------------------------
  // SUMMARY (cross-domain)
  // ------------------------------------------

  async getHRSummary(userId: string) {
    logger.info('HRService.getHRSummary', { userId });
    const access = await this.access(userId);
    const scope = access.aggregateWhere;

    const [employeeCount, activeContracts, latestPayroll] = await Promise.all([
      this.prisma.employee.count({ where: { ...scope, isActive: true } }),
      this.prisma.employmentContract.groupBy({
        by: ['type'],
        where: { status: 'active', employee: scope },
        _count: { id: true },
      }),
      this.prisma.payrollRecord.aggregate({
        where: { employee: scope },
        _sum: { totalEmployerCost: true, grossAmount: true, netAmount: true },
        _max: { period: true },
      }),
    ]);

    const contractsByType: Record<string, number> = {};
    for (const row of activeContracts) {
      contractsByType[row.type] = row._count.id;
    }

    let totalMonthlyPayroll = 0;
    const latestPeriod = latestPayroll._max.period;

    if (latestPeriod) {
      const periodPayroll = await this.prisma.payrollRecord.aggregate({
        where: { employee: scope, period: latestPeriod },
        _sum: { totalEmployerCost: true },
      });
      totalMonthlyPayroll = Number(periodPayroll._sum.totalEmployerCost ?? 0);
    }

    return {
      employeeCount,
      activeContractsByType: contractsByType,
      latestPeriod: latestPeriod ?? null,
      // Employer cost is not shown to a member (their own payslip side only).
      totalMonthlyPayroll: access.canCreate ? totalMonthlyPayroll : null,
    };
  }
}
