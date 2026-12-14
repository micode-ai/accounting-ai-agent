'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '@/lib/api/hr';
import type { ConfirmImportPayload, HrAbsence, HrContract, HrEmployee } from '@/types/hr.types';

const KEY = 'hr';

export const useHrAccess = () => useQuery({ queryKey: [KEY, 'access'], queryFn: api.fetchHrAccess, staleTime: 60_000 });

export const usePayroll = (q: api.PayrollQuery, enabled = true) =>
  useQuery({ queryKey: [KEY, 'payroll', q], queryFn: () => api.fetchPayroll(q), enabled });

export const useEmployees = (q: api.EmployeeQuery = {}) =>
  useQuery({ queryKey: [KEY, 'employees', q], queryFn: () => api.fetchEmployees(q) });

export const useContracts = (q: api.ContractQuery = {}) =>
  useQuery({ queryKey: [KEY, 'contracts', q], queryFn: () => api.fetchContracts(q) });

export const useAbsences = (q: api.AbsenceQuery = {}) =>
  useQuery({ queryKey: [KEY, 'absences', q], queryFn: () => api.fetchAbsences(q) });

export const useVacationBalance = (employeeId: string | null | undefined, year: number) =>
  useQuery({
    queryKey: [KEY, 'vacation', employeeId, year],
    queryFn: () => api.fetchVacationBalance(employeeId as string, year),
    enabled: !!employeeId,
  });

export const useEmployer = (enabled: boolean) =>
  useQuery({ queryKey: [KEY, 'employer'], queryFn: api.fetchEmployer, enabled });

export const useHrImports = () => useQuery({ queryKey: [KEY, 'imports'], queryFn: api.fetchHrImports });

/** Payroll checks; only admins and JDG owners may load them. */
export const useHrChecks = (enabled = true) =>
  useQuery({ queryKey: [KEY, 'checks'], queryFn: api.fetchHrChecks, enabled, staleTime: 30_000 });

/** All HR writes; each invalidates every HR query (lists are small and interdependent). */
export function useHrMutations() {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: [KEY] });
  const m = <A, R>(fn: (a: A) => Promise<R>) => useMutation({ mutationFn: fn, onSuccess }); // eslint-disable-line react-hooks/rules-of-hooks
  return {
    dismissCheck: m((key: string) => api.dismissHrCheck(key)),
    undismissCheck: m((key: string) => api.undismissHrCheck(key)),
    muteReconciliation: m((employeeId: string) => api.muteReconciliation(employeeId)),
    unmuteReconciliation: m((employeeId: string) => api.unmuteReconciliation(employeeId)),
    markPaid: m(({ id, paid }: { id: string; paid: boolean }) => api.markPayrollPaid(id, paid)),
    deletePayroll: m((id: string) => api.deletePayroll(id)),
    updateEmployerNip: m((nip: string | null) => api.updateEmployerNip(nip)),
    saveBatch: m(({ period, rows }: { period: string; rows: { contractId: string; bonuses?: number; deductions?: number }[] }) =>
      api.savePayrollBatch(period, rows)),
    createEmployee: m((data: Partial<HrEmployee>) => api.createEmployee(data)),
    updateEmployee: m(({ id, data }: { id: string; data: Partial<HrEmployee> & { linkedUserEmail?: string | null } }) => api.updateEmployee(id, data)),
    deleteEmployee: m((id: string) => api.deleteEmployee(id)),
    createContract: m((data: Partial<HrContract>) => api.createContract(data)),
    updateContract: m(({ id, data }: { id: string; data: Partial<HrContract> }) => api.updateContract(id, data)),
    terminateContract: m(({ id, endDate }: { id: string; endDate: string }) => api.terminateContract(id, endDate)),
    createAbsence: m((data: Partial<HrAbsence>) => api.createAbsence(data)),
    updateAbsence: m(({ id, data }: { id: string; data: Partial<HrAbsence> }) => api.updateAbsence(id, data)),
    deleteAbsence: m((id: string) => api.deleteAbsence(id)),
    uploadImport: m(({ file, locale }: { file: File; locale: string }) => api.uploadHrImport(file, locale)),
    confirmImport: m(({ id, payload }: { id: string; payload: ConfirmImportPayload }) => api.confirmHrImport(id, payload)),
  };
}
