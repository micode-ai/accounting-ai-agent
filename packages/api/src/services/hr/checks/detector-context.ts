/** Shared lookups for the payroll checks, built once per snapshot. */

import type { CheckSnapshot, HrCheckItem } from './types';
import { overlapsMonth } from './periods';

export const MONTHLY_TYPES = new Set(['employment', 'mandate_contract', 'board_resolution']);
const SICK_TYPES = new Set(['sick_leave', 'maternity']);

export type Row = CheckSnapshot['payrolls'][number];
export type Contract = CheckSnapshot['contracts'][number];

export class CheckContext {
  readonly names = new Map<string, string>();
  readonly deleted = new Set<string>();
  readonly contracts = new Map<string, Contract>();
  /** employee|contract|period → rows */
  readonly byMonth = new Map<string, Row[]>();

  constructor(readonly s: CheckSnapshot) {
    for (const e of s.employees) {
      this.names.set(e.id, `${e.firstName} ${e.lastName}`.trim());
      if (e.deleted) this.deleted.add(e.id);
    }
    for (const c of s.contracts) this.contracts.set(c.id, c);
    for (const r of s.payrolls) {
      const k = monthKey(r.employeeId, r.contractId, r.period);
      const list = this.byMonth.get(k);
      if (list) list.push(r);
      else this.byMonth.set(k, [r]);
    }
  }

  base(type: HrCheckItem['type'], severity: HrCheckItem['severity'], key: string, p: Partial<HrCheckItem> = {}): HrCheckItem {
    const employeeId = p.employeeId ?? null;
    return {
      key, type, severity,
      employeeId,
      employeeName: employeeId ? this.names.get(employeeId) ?? null : null,
      contractId: null, period: null, importId: null, payrollRecordId: null,
      ...p,
    };
  }

  sickIn(employeeId: string, period: string): boolean {
    return this.s.absences.some((a) => a.employeeId === employeeId && SICK_TYPES.has(a.type) && overlapsMonth(a.startDate, a.endDate, period));
  }
}

export const monthKey = (employeeId: string, contractId: string, period: string) => `${employeeId}|${contractId}|${period}`;
