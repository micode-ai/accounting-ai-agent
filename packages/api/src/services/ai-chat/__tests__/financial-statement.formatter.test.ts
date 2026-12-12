import { interimFreshness, payrollEstimate } from '../formatters/financial-statement.formatter';

describe('interimFreshness', () => {
  test('same day mid-month is fresh and covers the current month', () => {
    expect(interimFreshness('2026-12-12', new Date('2026-12-12T10:00:00Z'))).toEqual({ daysOld: 0, currentMonthCovered: true });
  });

  test('uses Warsaw time', () => {
    // 23:30 UTC on 31 December is 00:30 on 1 January in Warsaw
    expect(interimFreshness('2026-12-31', new Date('2026-12-31T23:30:00Z'))).toEqual({ daysOld: 1, currentMonthCovered: false });
  });

  test('counts days across a year end', () => {
    expect(interimFreshness('2026-12-12', new Date('2027-01-20T10:00:00Z')).daysOld).toBe(39);
  });
});

describe('payrollEstimate', () => {
  test('mid-month', () => {
    const r = payrollEstimate('2026-12-12', 110000, 12000);
    expect(r).not.toBeNull();
    expect(r!.fullMonths).toBe(11);
    expect(r!.month).toBe(12);
    expect(r!.monthlyPayroll).toBeCloseTo(10000, 2);
    expect(r!.estimatedResult).toBeCloseTo(2000, 2);
  });

  test('month end -> null', () => {
    expect(payrollEstimate('2026-11-30', 110000, -100)).toBeNull();
    expect(payrollEstimate('2028-02-29', 1000, 100)).toBeNull();
  });

  test('January mid-month -> null (no full month)', () => {
    expect(payrollEstimate('2026-01-15', 5000, 100)).toBeNull();
  });

  test('null or zero payroll, or null result -> null', () => {
    expect(payrollEstimate('2026-12-12', null, 100)).toBeNull();
    expect(payrollEstimate('2026-12-12', 0, 100)).toBeNull();
    expect(payrollEstimate('2026-12-12', 1000, null)).toBeNull();
  });

  test('net result 0 mid-month -> estimate returned', () => {
    const r = payrollEstimate('2026-12-12', 11000, 0);
    expect(r).toEqual({ fullMonths: 11, monthlyPayroll: 1000, month: 12, estimatedResult: -1000 });
  });
});
