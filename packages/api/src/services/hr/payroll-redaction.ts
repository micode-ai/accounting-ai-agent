import type { HrAccess } from './hr-access';

/** Employer-side figures an employee must never receive (their payslip shows only their own side). */
export const EMPLOYER_COST_FIELDS = [
  'totalEmployerCost', 'zusEmployerTotal', 'zusEmerytalneEmployer', 'zusRentoweEmployer', 'zusWypadkowe', 'zusFP', 'zusFGSP',
] as const;

type Owner = { userId: string | null; organizationId: string | null };

/** Nulls the employer fields of a payroll row the caller cannot write (a member's own payslip). */
export function redactEmployerCost<T extends { employee?: Owner | null }>(record: T, access: HrAccess): T {
  if (record.employee && access.canWrite(record.employee)) return record;
  const out = { ...record } as Record<string, unknown>;
  for (const f of EMPLOYER_COST_FIELDS) if (f in out) out[f] = null;
  return out as T;
}
