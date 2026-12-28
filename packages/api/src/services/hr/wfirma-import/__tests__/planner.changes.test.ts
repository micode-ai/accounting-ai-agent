import { planImport } from '../planner';
import type { PayrollRow, ParsedHrFile } from '../types';
import { emp, con, pay, snap, TODAY } from '../test-helpers/snapshot';

const prow = (o: Partial<PayrollRow> = {}): PayrollRow => ({
  person: 'Kowalski Jan', paidDate: new Date(Date.UTC(2026, 11, 1)), list: '1/12/2026', contractNumber: 'OZ 21/2026',
  period: '2026-12', paid: 0, remaining: 3600, net: 3600, gross: 5000, cost: 5000, bonus: 0, tax: 300,
  zusEmployee: 685.4, zusEmployer: null, ...o,
});
const file = (rows: PayrollRow[]): ParsedHrFile => ({ kind: 'payroll', rows, hasTax: true, hasZus: true });
const existing = pay({ grossAmount: 5000, netAmount: 3600, totalEmployerCost: 5000, incomeTax: 300, zusEmployeeTotal: 685.4, paidAt: null, paidAmount: 0, remainingAmount: 3600 });
const base = (payrolls = [existing]) => snap({ employees: [emp()], contracts: [con()], payrolls });

describe('planImport records re-import changes and periods', () => {
  it('amount update records a change', () => {
    const plan = planImport(file([prow({ gross: 5200, net: 3700 })]), base(), { today: TODAY });
    expect(plan.changes).toEqual([{
      payrollRecordId: 'p1', employeeId: 'e1', period: '2026-12',
      before: { gross: 5000, net: 3600 }, after: { gross: 5200, net: 3700 },
    }]);
  });

  it('tax and zus fields map to their check names', () => {
    const plan = planImport(file([prow({ tax: 320, zusEmployee: 700 })]), base(), { today: TODAY });
    expect(plan.changes[0]).toMatchObject({ before: { tax: 300, zusEmployee: 685.4 }, after: { tax: 320, zusEmployee: 700 } });
  });

  it('bonus or employer cost alone records no change', () => {
    expect(planImport(file([prow({ bonus: 100, cost: 5100 })]), base(), { today: TODAY }).changes).toEqual([]);
  });

  it('paid-only update records no change', () => {
    expect(planImport(file([prow({ paid: 3600, remaining: 0 })]), base(), { today: TODAY }).changes).toEqual([]);
    expect(planImport(file([prow()]), base(), { today: TODAY }).changes).toEqual([]);
  });

  it('a new row is not a change', () => {
    expect(planImport(file([prow()]), base([]), { today: TODAY }).changes).toEqual([]);
  });

  it('periods covered', () => {
    const rows = [
      prow({ period: '2026-11', list: '1/11/2026' }),
      prow({ period: '2026-10', list: '1/10/2026' }),
      prow({ period: '2026-11', list: '2/11/2026' }),
      prow({ person: 'Nieznany Ktos', period: '2026-12', list: '1/12/2026' }),
    ];
    const plan = planImport(file(rows), snap({ employees: [emp({ externalSource: 'wfirma' })], contracts: [con()] }), { today: TODAY });
    expect(plan.pending).toHaveLength(1);
    expect(plan.periods).toEqual(['2026-10', '2026-11']);
  });
});

describe('planImport: a column added later is not a change', () => {
  it('null to value records no change but still updates', () => {
    const noTax = pay({ grossAmount: 5000, netAmount: 3600, totalEmployerCost: 5000, incomeTax: null, zusEmployeeTotal: null, paidAt: null, paidAmount: 0, remainingAmount: 3600 });
    const plan = planImport(file([prow()]), snap({ employees: [emp()], contracts: [con()], payrolls: [noTax] }), { today: TODAY });
    expect(plan.changes).toEqual([]);
    expect(plan.ops).toEqual([{ op: 'updatePayroll', id: 'p1', data: expect.objectContaining({ incomeTax: 300, zusEmployeeTotal: 685.4 }) }]);
  });
});
