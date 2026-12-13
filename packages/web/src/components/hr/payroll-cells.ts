import type { HrPayrollRow } from '@/types/hr.types';
import { num } from './money';

/** Employee ZUS of a row: the wFirma total (null = not in the file) or the sum of our components. */
export function employeeZus(r: HrPayrollRow): number | null {
  if (r.source === 'wfirma') return num(r.zusEmployeeTotal);
  return (num(r.zusEmerytalne) ?? 0) + (num(r.zusRentowe) ?? 0) + (num(r.zusChorobowe) ?? 0) + (num(r.zusZdrowotne) ?? 0);
}

/** Income tax of a row: null on a wFirma row means "not in the file"; our rows treat null as 0. */
export function incomeTax(r: HrPayrollRow): number | null {
  const v = num(r.incomeTax);
  return r.source === 'wfirma' ? v : v ?? 0;
}

export const formatDate = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/** Sum of a column; null when any row is "not in the file", so a partial sum never looks complete. */
export function sumOrMissing(values: (number | null)[]): number | null {
  if (values.some((v) => v === null)) return null;
  return Math.round(values.reduce<number>((s, v) => s + (v as number), 0) * 100) / 100;
}
