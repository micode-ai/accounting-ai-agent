/**
 * Pure payroll-check detector: no I/O, no clock (today comes in the snapshot).
 * See docs/superpowers/specs/2026-12-14-hr-payroll-checks-design.md.
 */

import type { CheckField, CheckSnapshot, HrCheckItem } from './types';
import { monthsBetween, payoutDeadline, periodOf, prevPeriod } from './periods';
import { CheckContext, MONTHLY_TYPES, monthKey, type Row } from './detector-context';
import { reconcileItems } from './reconcile';

const JUMP_RATIO = 0.2;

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

/** About the last two payroll months: older unpaid history is not alarmed (first run after deploy, old imports). */
const UNPAID_LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000;
const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Check 5: unpaid after the 10th of M+1. wFirma rows are urgent only when a fresh file still shows them unpaid. */
function unpaid(ctx: CheckContext): HrCheckItem[] {
  const { s } = ctx;
  const out: HrCheckItem[] = [];
  const stale = new Map<string, { rows: number; seen: Date }>();
  for (const r of s.payrolls) {
    if (r.paidAt || r.netAmount <= 0) continue;
    const deadline = payoutDeadline(r.period);
    if (s.today < deadline || s.today.getTime() - deadline.getTime() > UNPAID_LOOKBACK_MS) continue;
    if (r.source === 'wfirma') {
      // When the file last showed this row: the latest import covering the month, or the row's own
      // creation (imports made before covered periods were recorded).
      const last = latestPayrollImport(s, r.period);
      const seen = last && last.createdAt > r.createdAt ? last.createdAt : r.createdAt;
      if (seen < deadline) {
        const prev = stale.get(r.period);
        stale.set(r.period, { rows: (prev?.rows ?? 0) + 1, seen: prev && prev.seen > seen ? prev.seen : seen });
        continue;
      }
    }
    out.push(ctx.base('unpaid', 'urgent', `unpaid:${r.id}`, {
      employeeId: r.employeeId, contractId: r.contractId, period: r.period, payrollRecordId: r.id, list: r.externalList,
    }));
  }
  for (const [period, { rows, seen }] of stale) {
    out.push(ctx.base('unpaid_stale', 'normal', `unpaid_stale:${period}`, { period, rows, asOf: isoDate(seen) }));
  }
  return out;
}

function latestPayrollImport(s: CheckSnapshot, period: string) {
  let best: CheckSnapshot['imports'][number] | null = null;
  for (const i of s.imports) {
    if (i.kind !== 'payroll' || !i.periods.includes(period)) continue;
    if (!best || i.createdAt > best.createdAt) best = i;
  }
  return best;
}

/** Check 6: amounts an import overwrote, while the row still exists. */
function reimportChanges(ctx: CheckContext): HrCheckItem[] {
  const ids = new Set(ctx.s.payrolls.map((r) => r.id));
  const out: HrCheckItem[] = [];
  for (const imp of ctx.s.imports) {
    for (const c of imp.changes) {
      if (!ids.has(c.payrollRecordId)) continue;
      const fields = [...new Set([...Object.keys(c.before), ...Object.keys(c.after)])] as CheckField[];
      out.push(ctx.base('reimport_changed', 'urgent', `reimport_changed:${imp.id}:${c.payrollRecordId}`, {
        employeeId: c.employeeId, period: c.period, importId: imp.id, payrollRecordId: c.payrollRecordId,
        contractId: ctx.s.payrolls.find((r) => r.id === c.payrollRecordId)?.contractId ?? null,
        changes: fields.map((field) => ({ field, before: c.before[field] ?? null, after: c.after[field] ?? null })),
      }));
    }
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
  return sortItems([...missingMonths(ctx), ...unknownPeople(ctx), ...grossJumps(ctx), ...reconcileItems(s, ctx), ...unpaid(ctx), ...reimportChanges(ctx)]);
}
