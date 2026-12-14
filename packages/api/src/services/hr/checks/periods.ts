/** Month arithmetic for payroll periods (YYYY-MM), in local time like the rest of the reminder code. */

const split = (p: string) => p.split('-').map(Number) as [number, number];
const fmt = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

/** Local midnight of the 11th of the following month: salary of M is due by the 10th of M+1 (KP art. 85). */
export function payoutDeadline(period: string): Date {
  const [y, m] = split(period);
  return new Date(y, m, 11);
}

export function prevPeriod(period: string): string {
  const [y, m] = split(period);
  return m === 1 ? fmt(y - 1, 12) : fmt(y, m - 1);
}

export function nextPeriod(period: string): string {
  const [y, m] = split(period);
  return m === 12 ? fmt(y + 1, 1) : fmt(y, m + 1);
}

export function periodOf(d: Date): string {
  return fmt(d.getFullYear(), d.getMonth() + 1);
}

/** Inclusive, ascending; empty when from > to. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let p = from; p <= to; p = nextPeriod(p)) out.push(p);
  return out;
}

/** The date range [start, end] (end null = open) touches the month. */
export function overlapsMonth(start: Date, end: Date | null, period: string): boolean {
  return periodOf(start) <= period && (end == null || periodOf(end) >= period);
}
