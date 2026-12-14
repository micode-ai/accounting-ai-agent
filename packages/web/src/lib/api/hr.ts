import { apiClient } from './api-client';
import { API_ENDPOINTS } from './endpoints';
import type {
  ConfirmImportPayload, HrAbsence, HrAccessInfo, HrContract, HrEmployee, HrImportItem, HrImportResult, HrPayrollRow,
  MonthPreview, Paged, VacationBalance, HrChecksResult, HrEmployer
} from '@/types/hr.types';

import { uploadHrImport as uploadFile } from './hr-import';

export { hrApiErrorCode } from './hr-import';

const H = API_ENDPOINTS.HR;
/** HR writes are not idempotent: a retried batch would come back 409 for a save that succeeded, and a 409 would wait ~7 s. */
const W = { retries: 0 };

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const fetchHrAccess = () => apiClient.get<HrAccessInfo>(H.ACCESS);

export interface PayrollQuery { period?: string; year?: number; employeeId?: string; limit?: number; scope?: 'hr' }
export const fetchPayroll = (q: PayrollQuery) => apiClient.get<Paged<HrPayrollRow>>(`${H.PAYROLL}${qs({ ...q })}`);
export const markPayrollPaid = (id: string, paid: boolean) => apiClient.patch<HrPayrollRow>(H.PAYROLL_PAID(id), { paid }, W);
export const deletePayroll = (id: string) => apiClient.delete<unknown>(H.PAYROLL_ITEM(id), W);
export const previewPayrollMonth = (period: string) => apiClient.post<MonthPreview>(H.PAYROLL_MONTH, { period }, W);
export const savePayrollBatch = (period: string, rows: { contractId: string; bonuses?: number; deductions?: number }[]) =>
  apiClient.post<{ saved: number }>(H.PAYROLL_BATCH, { period, rows }, W);

export interface EmployeeQuery { search?: string; includeDeleted?: boolean; limit?: number }
export const fetchEmployees = (q: EmployeeQuery = {}) => apiClient.get<Paged<HrEmployee>>(`${H.EMPLOYEES}${qs({ limit: 100, ...q })}`);
export const createEmployee = (data: Partial<HrEmployee>) => apiClient.post<HrEmployee>(H.EMPLOYEES, data, W);
export const updateEmployee = (id: string, data: Partial<HrEmployee> & { linkedUserEmail?: string | null }) => apiClient.put<HrEmployee>(H.EMPLOYEE(id), data, W);
export const deleteEmployee = (id: string) => apiClient.delete<unknown>(H.EMPLOYEE(id), W);
export const fetchLinkSuggestion = (id: string) =>
  apiClient.get<{ suggestion: { userId: string; email: string } | null }>(H.LINK_SUGGESTION(id));

export interface ContractQuery { employeeId?: string; status?: string; limit?: number }
export const fetchContracts = (q: ContractQuery = {}) => apiClient.get<Paged<HrContract>>(`${H.CONTRACTS}${qs({ limit: 100, ...q })}`);
export const createContract = (data: Partial<HrContract>) => apiClient.post<HrContract>(H.CONTRACTS, data, W);
export const updateContract = (id: string, data: Partial<HrContract>) => apiClient.put<HrContract>(H.CONTRACT(id), data, W);
export const terminateContract = (id: string, endDate: string) => apiClient.patch<HrContract>(H.CONTRACT_TERMINATE(id), { endDate }, W);

export interface AbsenceQuery { employeeId?: string; year?: number; limit?: number }
export const fetchAbsences = (q: AbsenceQuery = {}) => apiClient.get<Paged<HrAbsence>>(`${H.ABSENCES}${qs({ limit: 100, ...q })}`);
export const createAbsence = (data: Partial<HrAbsence>) => apiClient.post<HrAbsence>(H.ABSENCES, data, W);
export const updateAbsence = (id: string, data: Partial<HrAbsence>) => apiClient.put<HrAbsence>(H.ABSENCE(id), data, W);
export const deleteAbsence = (id: string) => apiClient.delete<unknown>(H.ABSENCE(id), W);
export const fetchVacationBalance = (employeeId: string, year: number) =>
  apiClient.get<VacationBalance>(`${H.VACATION}${qs({ employeeId, year })}`);

/** Upload of a wFirma HR file; the server also returns the summary and the held rows. */
export const uploadHrImport = (file: File, locale: string) => uploadFile(file, locale) as Promise<HrImportResult>;

// Payroll checks (admin only)
/** A PDF from the API as a blob (payslips); the same Bearer-token fetch as the KSeF invoice download. */
export const fetchPdf = async (path: string): Promise<Blob> => {
  const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL}${path}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
  });
  if (!response.ok) throw new Error('download_failed');
  return response.blob();
};
export const fetchEmployer = () => apiClient.get<HrEmployer>(H.EMPLOYER);
export const updateEmployerNip = (nip: string | null) => apiClient.put<HrEmployer>(H.EMPLOYER, { nip }, W);

export const fetchHrChecks = () => apiClient.get<HrChecksResult>(H.CHECKS);
export const dismissHrCheck = (key: string) => apiClient.post<unknown>(H.CHECK_DISMISS(key), {}, W);
export const undismissHrCheck = (key: string) => apiClient.delete<unknown>(H.CHECK_DISMISS(key), W);
export const muteReconciliation = (employeeId: string) => apiClient.post<unknown>(H.CHECK_MUTE(employeeId), {}, W);
export const unmuteReconciliation = (employeeId: string) => apiClient.delete<unknown>(H.CHECK_MUTE(employeeId), W);

export const fetchHrImports = () => apiClient.get<HrImportItem[]>(H.IMPORTS);
export const confirmHrImport = (id: string, payload: ConfirmImportPayload) =>
  apiClient.post<HrImportResult>(H.IMPORT_CONFIRM(id), payload, W);

/** CSV of employees in wFirma's import format (admin). */
export async function downloadEmployeesCsv(): Promise<Blob> {
  const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL}${H.EXPORT_WFIRMA}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || 'export_failed');
  }
  return response.blob();
}
