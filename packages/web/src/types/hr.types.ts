/** Web types for the /hr section. Decimal columns arrive from the API as strings. */
export type Num = string | number | null;

export type HrRole = 'admin' | 'member' | 'personal';
export interface HrAccessInfo {
  role: HrRole;
  linkedEmployeeId: string | null;
}

export type ContractType = 'employment' | 'mandate_contract' | 'work_contract' | 'board_resolution' | 'dividend';
export type ContractStatus = 'draft' | 'active' | 'terminated' | 'expired';
export type AbsenceType = 'vacation' | 'sick_leave' | 'maternity' | 'unpaid' | 'other';

export interface HrEmployee {
  id: string;
  firstName: string;
  lastName: string;
  pesel: string | null;
  email: string | null;
  phone: string | null;
  street: string | null;
  city: string | null;
  zip: string | null;
  bankAccount: string | null;
  taxOffice: string | null;
  hiredAt: string | null;
  isActive: boolean;
  deletedAt: string | null;
  linkedUserId: string | null;
  externalSource: string | null;
  vacationEntitlementDays: 20 | 26 | null;
  userId: string | null;
  organizationId: string | null;
}

export interface HrContract {
  id: string;
  employeeId: string;
  type: ContractType;
  status: ContractStatus;
  source: 'manual' | 'wfirma';
  externalNumber: string | null;
  startDate: string;
  endDate: string | null;
  baseSalaryGross: Num;
  agreedNet: Num;
  costDeductionRate?: Num;
  pit2Filed: boolean;
  notes: string | null;
  employee?: Pick<HrEmployee, 'id' | 'firstName' | 'lastName'>;
}

export interface HrPayrollRow {
  id: string;
  employeeId: string;
  contractId: string;
  period: string;
  source: 'calculated' | 'wfirma';
  externalList: string;
  grossAmount: Num;
  netAmount: Num;
  incomeTax: Num;
  zusEmployeeTotal: Num;
  zusEmerytalne: Num;
  zusRentowe: Num;
  zusChorobowe: Num;
  zusZdrowotne: Num;
  totalEmployerCost: Num;
  paidAt: string | null;
  employee: Pick<HrEmployee, 'id' | 'firstName' | 'lastName' | 'deletedAt'> & { linkedUserId?: string | null };
  contract: Pick<HrContract, 'type'> & { externalNumber?: string | null };
}

export interface HrAbsence {
  id: string;
  employeeId: string;
  type: AbsenceType;
  startDate: string;
  endDate: string;
  businessDays: number;
  notes: string | null;
  employee?: Pick<HrEmployee, 'id' | 'firstName' | 'lastName'>;
}

export interface Paged<T> {
  data: T[];
  total: number;
}

export interface VacationBalance {
  employeeId: string;
  year: number;
  totalEntitlement: number;
  usedDays: number;
  remaining: number;
}

export interface PayrollCalculation {
  gross: number;
  net: number;
  incomeTax: number;
  totalEmployerCost: number;
  zusEmployee: { total?: number; emerytalne: number; rentowe: number; chorobowe: number; zdrowotne: number };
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
export interface MonthPreview {
  rows: MonthRow[];
  skipped: MonthSkip[];
}

export interface HrImportSummary {
  created: number;
  cardsCreated: number;
  updated: number;
  unchanged: number;
  replacedCalculated: number;
  linkedContracts: number;
  skipped: { reason: string; count: number }[];
  held: number;
  missingTaxZus: boolean;
}
export interface HrPendingRow {
  index: number;
  kind: 'employees' | 'contracts' | 'payroll';
  name: string;
  reason: 'unknown_person' | 'ambiguous';
  candidates?: { employeeId: string; name: string }[];
}
export interface HrImportItem {
  id: string;
  kind: 'employees' | 'contracts' | 'payroll';
  status: 'applied' | 'needs_confirmation';
  fileName: string | null;
  createdAt: string;
  summary: HrImportSummary;
  pending: HrPendingRow[];
}

export interface HrImportResult {
  importId: string;
  kind: HrImportItem['kind'];
  status: HrImportItem['status'];
  summary: HrImportSummary;
  pending: HrPendingRow[];
}

export interface ConfirmImportPayload {
  assign?: { index: number; employeeId: string }[];
  create?: number[];
  skip?: number[];
}

export type HrCheckType = 'reconciliation' | 'missing_month' | 'unknown_person' | 'gross_jump' | 'unpaid' | 'unpaid_stale' | 'reimport_changed';
export type HrCheckField = 'gross' | 'net' | 'tax' | 'zusEmployee' | 'zusEmployer';

/** A payroll check from GET /api/hr/checks (admin only). */
export interface HrCheckItem {
  key: string;
  type: HrCheckType;
  severity: 'urgent' | 'normal';
  employeeId: string | null;
  employeeName: string | null;
  contractId: string | null;
  period: string | null;
  importId: string | null;
  payrollRecordId: string | null;
  mismatches?: { field: HrCheckField; wfirma: number; ours: number }[];
  changes?: { field: HrCheckField; before: number | null; after: number | null }[];
  grossPrev?: number;
  grossNow?: number;
  list?: string;
  asOf?: string | null;
  rows?: number;
  held?: number;
}

/** Employer printed on payslips; editable only by an org admin (a JDG owner's NIP comes from KSeF). */
export interface HrEmployer {
  name: string;
  nip: string | null;
  /** A NIP is stored (KSeF settings) but fails the checksum, so payslips show none. */
  nipInvalid?: boolean;
  editable: boolean;
}

export interface HrChecksResult {
  items: HrCheckItem[];
  counts: { urgent: number; normal: number };
  muted: { employeeId: string; name: string }[];
}
