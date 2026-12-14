/**
 * HR payroll checks: items the admin should look at. Keys are stable, so a dismissal or a
 * notification mark stored against a key survives recomputation.
 */

import type { AbsenceType, ContractStatus, PaymentType } from '@prisma/client';

export type HrCheckType =
  | 'reconciliation'
  | 'missing_month'
  | 'unknown_person'
  | 'gross_jump'
  | 'unpaid'
  | 'unpaid_stale'
  | 'reimport_changed';

export type HrCheckSeverity = 'urgent' | 'normal';

export type CheckField = 'gross' | 'net' | 'tax' | 'zusEmployee' | 'zusEmployer';

export interface HrCheckItem {
  key: string;
  type: HrCheckType;
  severity: HrCheckSeverity;
  employeeId: string | null;
  employeeName: string | null;
  contractId: string | null;
  period: string | null;
  importId: string | null;
  payrollRecordId: string | null;
  /** reconciliation: wFirma figure vs our calculation */
  mismatches?: { field: CheckField; wfirma: number; ours: number }[];
  /** reimport_changed: figures before and after the import */
  changes?: { field: CheckField; before: number | null; after: number | null }[];
  /** gross_jump: month totals without bonuses */
  grossPrev?: number;
  grossNow?: number;
  /** unpaid: wFirma list number ('' for our calculated rows) */
  list?: string;
  /** unpaid_stale: date (YYYY-MM-DD) of the last import covering the month, null when none */
  asOf?: string | null;
  /** unpaid_stale: unpaid rows of the month */
  rows?: number;
  /** unknown_person: rows held for the admin */
  held?: number;
}

/** A wFirma payroll row whose amounts an import overwrote (amount fields only; never PESEL or names). */
export interface PayrollChange {
  payrollRecordId: string;
  employeeId: string;
  period: string;
  before: Partial<Record<CheckField, number | null>>;
  after: Partial<Record<CheckField, number | null>>;
}

export interface CheckSnapshot {
  today: Date;
  employees: { id: string; firstName: string; lastName: string; deleted: boolean }[];
  contracts: {
    id: string;
    employeeId: string;
    type: PaymentType;
    status: ContractStatus;
    startDate: Date;
    endDate: Date | null;
    costDeductionRate: number | null;
    pit2Filed: boolean;
    updatedAt: Date;
  }[];
  payrolls: {
    id: string;
    employeeId: string;
    contractId: string;
    period: string;
    source: 'calculated' | 'wfirma';
    externalList: string;
    grossAmount: number;
    bonuses: number;
    netAmount: number;
    incomeTax: number | null;
    zusEmployeeTotal: number | null;
    zusEmployerTotal: number | null;
    taxBase: number | null;
    paidAt: Date | null;
    createdAt: Date;
  }[];
  absences: { employeeId: string; type: AbsenceType; startDate: Date; endDate: Date }[];
  imports: {
    id: string;
    kind: 'employees' | 'contracts' | 'payroll';
    status: 'applied' | 'needs_confirmation';
    createdAt: Date;
    periods: string[];
    held: number;
    changes: PayrollChange[];
  }[];
  mutedEmployeeIds: string[];
}
