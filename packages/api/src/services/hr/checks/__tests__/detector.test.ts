import { detectChecks } from '../detector';
import { payoutDeadline, prevPeriod } from '../periods';
import { contract, d, months, row, snap } from '../test-helpers/snapshot';

const keys = (s: Parameters<typeof detectChecks>[0]) => detectChecks(s).map((i) => i.key);

describe('periods', () => {
  it('december deadline is january 11 next year', () => {
    expect(payoutDeadline('2026-12')).toEqual(new Date(2027, 0, 11));
    expect(prevPeriod('2027-01')).toBe('2026-12');
  });
});

describe('missing month', () => {
  const rows = months(1, 10).map((p) => row(p));

  it('missing month raised from the 11th', () => {
    expect(keys(snap({ today: d(2026, 12, 10), contracts: [contract()], payrolls: rows }))).not.toContain('missing_month:e1:c1:2026-11');
    const items = detectChecks(snap({ today: d(2026, 12, 11), contracts: [contract()], payrolls: rows }));
    const item = items.find((i) => i.key === 'missing_month:e1:c1:2026-11');
    expect(item).toMatchObject({ type: 'missing_month', severity: 'normal', employeeName: 'Anna Testowa', period: '2026-11' });
    expect(items.filter((i) => i.type === 'missing_month')).toHaveLength(1);
  });

  it('missing month never before the first payroll row of the scope', () => {
    const s = snap({ contracts: [contract({ startDate: d(2025, 3, 1) })], payrolls: months(6, 11).map((p) => row(p)) });
    expect(detectChecks(s).filter((i) => i.type === 'missing_month')).toEqual([]);
  });

  it('missing month only for active monthly types', () => {
    for (const c of [contract({ type: 'work_contract' }), contract({ type: 'dividend' }), contract({ status: 'terminated' }), contract({ status: 'draft' })]) {
      expect(keys(snap({ contracts: [c], payrolls: rows }))).not.toContain('missing_month:e1:c1:2026-11');
    }
    for (const c of [contract({ type: 'mandate_contract' }), contract({ type: 'board_resolution' })]) {
      expect(keys(snap({ contracts: [c], payrolls: rows }))).toContain('missing_month:e1:c1:2026-11');
    }
  });

  it('missing month stops at contract end', () => {
    const s = snap({ contracts: [contract({ endDate: d(2026, 9, 15) })], payrolls: months(1, 8).map((p) => row(p)) });
    expect(keys(s)).toEqual(['missing_month:e1:c1:2026-09']);
  });

  it('deleted employee gets no missing month', () => {
    const s = snap({
      employees: [{ id: 'e1', firstName: 'Anna', lastName: 'Testowa', deleted: true }],
      contracts: [contract()], payrolls: rows,
    });
    expect(detectChecks(s).filter((i) => i.type === 'missing_month')).toEqual([]);
  });
});

describe('unknown person', () => {
  it('unknown person per held import', () => {
    const imp = { id: 'i1', kind: 'payroll' as const, createdAt: d(2026, 12, 1), periods: [], changes: [] };
    const items = detectChecks(snap({ imports: [{ ...imp, status: 'needs_confirmation', held: 2 }, { ...imp, id: 'i2', status: 'applied', held: 0 }] }));
    expect(items).toEqual([expect.objectContaining({ key: 'unknown_person:i1', type: 'unknown_person', severity: 'normal', importId: 'i1', held: 2 })]);
  });
});

describe('gross jump', () => {
  const s = (now: number, extra: Partial<Parameters<typeof snap>[0]> = {}, prevExtra = {}, nowExtra = {}) =>
    snap({
      contracts: [contract({ startDate: d(2026, 1, 1) })],
      payrolls: [...months(1, 9).map((p) => row(p)), row('2026-10', prevExtra), row('2026-11', { grossAmount: now, ...nowExtra })],
      ...extra,
    });

  it('gross jump over 20 percent', () => {
    const item = detectChecks(s(6100)).find((i) => i.type === 'gross_jump');
    expect(item).toMatchObject({ key: 'gross_jump:e1:c1:2026-11', grossPrev: 5000, grossNow: 6100, severity: 'normal' });
    expect(detectChecks(s(6000)).filter((i) => i.type === 'gross_jump')).toEqual([]);
  });

  it('gross jump ignores bonuses', () => {
    expect(detectChecks(s(7000, {}, {}, { bonuses: 2000 })).filter((i) => i.type === 'gross_jump')).toEqual([]);
  });

  it('gross jump sums several lists', () => {
    const base = s(3000);
    base.payrolls.push(row('2026-11', { grossAmount: 3100, externalList: '2/11/2026' }));
    expect(detectChecks(base).find((i) => i.type === 'gross_jump')).toMatchObject({ grossNow: 6100 });
  });

  it('gross jump skipped', () => {
    const jumps = (x: ReturnType<typeof snap>) => detectChecks(x).filter((i) => i.type === 'gross_jump');
    expect(jumps(s(6100, { contracts: [contract({ updatedAt: d(2026, 11, 5) })] }))).toEqual([]);
    expect(jumps(s(6100, { absences: [{ employeeId: 'e1', type: 'sick_leave', startDate: d(2026, 10, 3), endDate: d(2026, 10, 7) }] }))).toEqual([]);
    expect(jumps(s(6100, { absences: [{ employeeId: 'e1', type: 'maternity', startDate: d(2026, 11, 3), endDate: d(2027, 3, 7) }] }))).toEqual([]);
    expect(jumps(s(6100, { contracts: [contract({ startDate: d(2026, 10, 1) })] }))).toEqual([]);
    expect(jumps(s(6100, { contracts: [contract({ endDate: d(2026, 11, 20) })] }))).toEqual([]);
  });
});
