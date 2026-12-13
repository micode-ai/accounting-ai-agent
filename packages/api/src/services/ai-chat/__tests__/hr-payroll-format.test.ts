import { Prisma } from '@prisma/client';
import { formatPayrollRecords } from '../formatters/hr.formatter';

const d = (n: number) => new Prisma.Decimal(n);

function rec(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pr-1',
    employeeId: 'e1',
    contractId: 'c1',
    period: '2026-12',
    grossAmount: d(6924.18),
    bonuses: d(0),
    deductions: d(0),
    zusEmerytalne: null,
    zusRentowe: null,
    zusChorobowe: null,
    zusZdrowotne: null,
    zusEmerytalneEmployer: null,
    zusRentoweEmployer: null,
    zusWypadkowe: null,
    zusFP: null,
    zusFGSP: null,
    taxBase: null,
    incomeTax: null,
    netAmount: d(5500),
    totalEmployerCost: d(6924.18),
    source: 'calculated',
    externalList: '',
    zusEmployeeTotal: null,
    zusEmployerTotal: null,
    paidAmount: null,
    remainingAmount: null,
    paidAt: null,
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    employee: { firstName: 'Jan', lastName: 'Kowalski' },
    ...overrides,
  } as any;
}

describe('formatPayrollRecords with imported records', () => {
  it('shows "not in the file" for an imported record without tax and ZUS', () => {
    const out = formatPayrollRecords([rec({ source: 'wfirma' })], 'en');
    expect(out).toContain('not in the file');
    expect(out).toContain('wFirma');
  });

  it('shows tax and employee ZUS totals for an imported record that has them', () => {
    const out = formatPayrollRecords([rec({ source: 'wfirma', incomeTax: d(801), zusEmployeeTotal: d(623.18) })], 'en');
    expect(out).toMatch(/801[.,]00/);
    expect(out).toMatch(/623[.,]18/);
    expect(out).not.toContain('not in the file');
  });

  it('sums ZUS components for a calculated record', () => {
    const out = formatPayrollRecords(
      [rec({ zusEmerytalne: d(100), zusRentowe: d(0), zusChorobowe: d(0), zusZdrowotne: d(50), incomeTax: d(10) })],
      'en',
    );
    expect(out).toMatch(/150[.,]00/);
    expect(out).not.toContain('wFirma');
  });
});
