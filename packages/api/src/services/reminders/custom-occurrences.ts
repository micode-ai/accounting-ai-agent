/**
 * Occurrence expansion for custom reminders. All dates are UTC-midnight
 * (matching Prisma `@db.Date` values); `from`/`to` are inclusive.
 */
const dayKey = (d: Date): number => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export function expandOccurrences(
  r: { id: string; date: Date; repeat: 'none' | 'monthly' },
  from: Date,
  to: Date
): Date[] {
  const start = dayKey(r.date);
  const lo = dayKey(from);
  const hi = dayKey(to);
  if (r.repeat === 'none') {
    return start >= lo && start <= hi ? [new Date(start)] : [];
  }

  const day = r.date.getUTCDate();
  const out: Date[] = [];
  let y = r.date.getUTCFullYear();
  let m = r.date.getUTCMonth();
  for (;;) {
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const t = Date.UTC(y, m, Math.min(day, lastDay));
    if (t > hi) break;
    if (t >= lo && t >= start) out.push(new Date(t));
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return out;
}
