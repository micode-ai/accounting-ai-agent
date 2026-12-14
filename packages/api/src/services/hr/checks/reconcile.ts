/**
 * Check 1: recompute tax, employee ZUS and net of a wFirma month from its gross, and flag
 * differences above 1 zł. Rows we cannot reproduce reliably are skipped, never flagged.
 */

import { calculateForContract } from '../payroll-calculator';
import { getTaxConfig } from '../tax-config';
import type { CheckSnapshot, HrCheckItem, CheckField } from './types';
import { CheckContext, monthKey } from './detector-context';
import { monthsBetween, periodOf } from './periods';

const TOLERANCE = 1;
const round2 = (n: number) => Math.round(n * 100) / 100;
type Row = CheckSnapshot['payrolls'][number];

/** Same rules as PayrollService.getYtd: earlier rows of this year at this payer. */
export function ytdFromRows(s: CheckSnapshot, employeeId: string, period: string): { income: number; taxBase: number } {
  const yearStart = `${period.slice(0, 4)}-01`;
  const typeOf = new Map(s.contracts.map((c) => [c.id, c.type]));
  let income = 0;
  let taxBase = 0;
  for (const r of s.payrolls) {
    if (r.employeeId !== employeeId || r.period < yearStart || r.period >= period) continue;
    const type = typeOf.get(r.contractId);
    if (type === 'employment' || type === 'mandate_contract') income += r.grossAmount;
    if (type !== 'employment') continue;
    if (r.source === 'calculated') taxBase += r.taxBase ?? 0;
    else taxBase += r.taxBase != null ? r.taxBase : r.grossAmount - (r.zusEmployeeTotal ?? 0);
  }
  return { income: round2(income), taxBase: round2(taxBase) };
}

/** Every month of the year before M (from January or the first contract start) has a payroll row. */
export function ytdComplete(s: CheckSnapshot, employeeId: string, period: string): boolean {
  const yearStart = `${period.slice(0, 4)}-01`;
  const starts = s.contracts.filter((c) => c.employeeId === employeeId).map((c) => periodOf(c.startDate));
  const first = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : yearStart;
  const from = first > yearStart ? first : yearStart;
  const have = new Set(s.payrolls.filter((r) => r.employeeId === employeeId).map((r) => r.period));
  return monthsBetween(from, period).slice(0, -1).every((p) => have.has(p));
}

const sumOrNull = (rows: Row[], f: (r: Row) => number | null): number | null => {
  let total = 0;
  for (const r of rows) {
    const v = f(r);
    if (v == null) return null;
    total += v;
  }
  return round2(total);
};

export function reconcileItems(s: CheckSnapshot, ctx: CheckContext = new CheckContext(s)): HrCheckItem[] {
  const muted = new Set(s.mutedEmployeeIds);
  const groups = new Map<string, Row[]>();
  for (const r of s.payrolls) {
    if (r.source !== 'wfirma') continue;
    const k = monthKey(r.employeeId, r.contractId, r.period);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }

  const out: HrCheckItem[] = [];
  for (const rows of groups.values()) {
    const { employeeId, contractId, period } = rows[0];
    const c = ctx.contracts.get(contractId);
    if (!c || c.type === 'dividend' || muted.has(employeeId)) continue;
    if (ctx.sickIn(employeeId, period) || !ytdComplete(s, employeeId, period)) continue;

    const gross = round2(rows.reduce((sum, r) => sum + r.grossAmount, 0));
    // Same reading as PayrollService.calculatePayroll: no rate (or 0) means the standard 20%.
    const costRate = c.costDeductionRate ? c.costDeductionRate / 100 : 0.2;
    const ours = calculateForContract(c.type, gross, getTaxConfig(Number(period.slice(0, 4))), costRate, c.pit2Filed,
      ytdFromRows(s, employeeId, period));
    const social = round2(ours.zusEmployee.emerytalne + ours.zusEmployee.rentowe + ours.zusEmployee.chorobowe);

    const mismatches: { field: CheckField; wfirma: number; ours: number }[] = [];
    const tax = sumOrNull(rows, (r) => r.incomeTax);
    if (tax != null && Math.abs(tax - ours.incomeTax) > TOLERANCE) mismatches.push({ field: 'tax', wfirma: tax, ours: ours.incomeTax });
    // "ZUS pracownika" may hold the social part only or social + health: either counts as a match.
    const zus = sumOrNull(rows, (r) => r.zusEmployeeTotal);
    if (zus != null && Math.abs(zus - social) > TOLERANCE && Math.abs(zus - ours.zusEmployee.total) > TOLERANCE) {
      mismatches.push({ field: 'zusEmployee', wfirma: zus, ours: social });
    }
    const net = round2(rows.reduce((sum, r) => sum + r.netAmount, 0));
    if (Math.abs(net - ours.net) > TOLERANCE) mismatches.push({ field: 'net', wfirma: net, ours: ours.net });

    if (mismatches.length) {
      out.push(ctx.base('reconciliation', 'normal', `reconciliation:${employeeId}:${contractId}:${period}`, {
        employeeId, contractId, period, mismatches,
      }));
    }
  }
  return out;
}
