/**
 * Pure payroll-check detector: no I/O, no clock (today comes in the snapshot).
 * See docs/superpowers/specs/2026-12-14-hr-payroll-checks-design.md.
 */

import type { CheckSnapshot, HrCheckItem } from './types';
import { monthsBetween, overlapsMonth, payoutDeadline, periodOf, prevPeriod } from './periods';

const MONTHLY_TYPES = new Set(['employment', 'mandate_contract', 'board_resolution']);
const SICK_TYPES = new Set(['sick_leave', 'maternity']);
const JUMP_RATIO = 0.2;

type Row = CheckSnapshot['payrolls'][number];
type Contract = CheckSnapshot['contracts'][number];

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

/** The latest period whose payout deadline has passed. */
function lastDuePeriod(today: Date): string {
  let p = periodOf(today);
  while (payoutDeadline(p) > today) p = prevPeriod(p);
  return p;
}

function missingMonths(ctx: CheckContext): HrCheckItem[] {
  const { s } = ctx;
  if (!s.payrolls.length) return [];
  const firstData = s.payrolls.reduce((min, r) => (r.period < min ? r.period : min), s.payrolls[0].period);
  const last = lastDuePeriod(s.today);
  const out: HrCheckItem[] = [];
  for (const c of s.contracts) {
    if (c.status !== 'active' || !MONTHLY_TYPES.has(c.type) || ctx.deleted.has(c.employeeId)) continue;
    const start = periodOf(c.startDate) > firstData ? periodOf(c.startDate) : firstData;
    const end = c.endDate && periodOf(c.endDate) < last ? periodOf(c.endDate) : last;
    for (const period of monthsBetween(start, end)) {
      if (ctx.byMonth.has(monthKey(c.employeeId, c.id, period))) continue;
      out.push(ctx.base('missing_month', 'normal', `missing_month:${c.employeeId}:${c.id}:${period}`, {
        employeeId: c.employeeId, contractId: c.id, period,
      }));
    }
  }
  return out;
}

function unknownPeople(ctx: CheckContext): HrCheckItem[] {
  return ctx.s.imports
    .filter((i) => i.status === 'needs_confirmation')
    .map((i) => ctx.base('unknown_person', 'normal', `unknown_person:${i.id}`, { importId: i.id, held: i.held }));
}

const baseGross = (rows: Row[]) => Math.round(rows.reduce((sum, r) => sum + r.grossAmount - r.bonuses, 0) * 100) / 100;

function grossJumps(ctx: CheckContext): HrCheckItem[] {
  const out: HrCheckItem[] = [];
  for (const rows of ctx.byMonth.values()) {
    const { employeeId, contractId, period } = rows[0];
    const prev = prevPeriod(period);
    const prevRows = ctx.byMonth.get(monthKey(employeeId, contractId, prev));
    const c = ctx.contracts.get(contractId);
    if (!prevRows || !c) continue;
    if (periodOf(c.startDate) >= prev) continue; // M-1 is the first (partial) month
    if (c.endDate && periodOf(c.endDate) <= period) continue; // M is the last (partial) month
    const prevCreated = Math.min(...prevRows.map((r) => r.createdAt.getTime()));
    if (c.updatedAt.getTime() > prevCreated) continue; // contract changed since M-1
    if (ctx.sickIn(employeeId, period) || ctx.sickIn(employeeId, prev)) continue;
    const grossPrev = baseGross(prevRows);
    const grossNow = baseGross(rows);
    if (grossPrev <= 0 || Math.abs(grossNow - grossPrev) / grossPrev <= JUMP_RATIO) continue;
    out.push(ctx.base('gross_jump', 'normal', `gross_jump:${employeeId}:${contractId}:${period}`, {
      employeeId, contractId, period, grossPrev, grossNow,
    }));
  }
  return out;
}

export function sortItems(items: HrCheckItem[]): HrCheckItem[] {
  return items.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'urgent' ? -1 : 1;
    const pa = a.period ?? '';
    const pb = b.period ?? '';
    if (pa !== pb) return pa < pb ? 1 : -1;
    return (a.employeeName ?? '').localeCompare(b.employeeName ?? '') || a.key.localeCompare(b.key);
  });
}

export function detectChecks(s: CheckSnapshot): HrCheckItem[] {
  const ctx = new CheckContext(s);
  return sortItems([...missingMonths(ctx), ...unknownPeople(ctx), ...grossJumps(ctx)]);
}
