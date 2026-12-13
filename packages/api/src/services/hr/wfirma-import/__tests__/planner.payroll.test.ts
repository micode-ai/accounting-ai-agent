import { planImport } from '../planner';
import type { PayrollRow, ParsedHrFile } from '../types';
import { emp, con, pay, snap, TODAY } from '../test-helpers/snapshot';

const prow = (o: Partial<PayrollRow> = {}): PayrollRow => ({
  person: 'Kowalski Jan', paidDate: new Date(Date.UTC(2026, 11, 1)), list: '1/12/2026', contractNumber: 'OZ 21/2026',
  period: '2026-12', paid: 5500, remaining: 0, net: 5500, gross: 6924.18, cost: 6924.18, bonus: 0, tax: null,
  zusEmployee: null, zusEmployer: null, ...o,
});
const file = (rows: PayrollRow[], hasTax = false, hasZus = false): ParsedHrFile => ({ kind: 'payroll', rows, hasTax, hasZus });
const opts = { today: TODAY };
const creates = (plan: ReturnType<typeof planImport>) => plan.ops.filter((o) => o.op === 'createPayroll') as any[];

describe('planImport — payroll', () => {
  it('imports a row as a wfirma record with null tax and ZUS when the file has no such columns', () => {
    const plan = planImport(file([prow()]), snap({ employees: [emp()], contracts: [con()] }), opts);
    expect(creates(plan)).toHaveLength(1);
    expect(creates(plan)[0].data).toMatchObject({
      employeeId: 'e1', contractId: 'c1', period: '2026-12', source: 'wfirma', externalList: '1/12/2026',
      netAmount: 5500, grossAmount: 6924.18, totalEmployerCost: 6924.18, incomeTax: null, zusEmployeeTotal: null,
    });
    expect(plan.summary).toMatchObject({ created: 1, missingTaxZus: true });
  });

  it('stores tax 801 and employee ZUS 623.18 when the columns exist', () => {
    const plan = planImport(file([prow({ tax: 801, zusEmployee: 623.18, zusEmployer: 0 })], true, true), snap({ employees: [emp()], contracts: [con()] }), opts);
    expect(creates(plan)[0].data).toMatchObject({ incomeTax: 801, zusEmployeeTotal: 623.18, zusEmployerTotal: 0 });
    expect(plan.summary.missingTaxZus).toBe(false);
  });

  it('replaces our calculated record for the same employee and period', () => {
    const calc = pay({ id: 'calc-1', source: 'calculated', externalList: '' });
    const plan = planImport(file([prow()]), snap({ employees: [emp()], contracts: [con()], payrolls: [calc] }), opts);
    expect(plan.ops[0]).toEqual({ op: 'deletePayroll', ids: ['calc-1'] });
    expect(plan.summary.replacedCalculated).toBe(1);
    expect(creates(plan)).toHaveLength(1);
  });

  it('keeps two lists of the same month as two records', () => {
    const plan = planImport(file([prow(), prow({ list: '2/12/2026', gross: 1000, net: 800, cost: 1000 })]), snap({ employees: [emp()], contracts: [con()] }), opts);
    expect(creates(plan).map((c) => c.data.externalList)).toEqual(['1/12/2026', '2/12/2026']);
  });

  it('a second identical import is all unchanged and writes nothing', () => {
    const plan = planImport(file([prow()]), snap({ employees: [emp()], contracts: [con()], payrolls: [pay()] }), opts);
    expect(plan.ops).toEqual([]);
    expect(plan.summary.unchanged).toBe(1);
  });

  it('updates the amounts when wFirma changed them', () => {
    const plan = planImport(file([prow({ net: 5600 })]), snap({ employees: [emp()], contracts: [con()], payrolls: [pay()] }), opts);
    expect(plan.ops).toEqual([{ op: 'updatePayroll', id: 'p1', data: expect.objectContaining({ netAmount: 5600 }) }]);
    expect(plan.summary.updated).toBe(1);
  });

  it('does not clear a paid mark when the file shows a remaining balance', () => {
    const marked = pay({ paidAt: new Date(Date.UTC(2026, 11, 5)) });
    const plan = planImport(file([prow({ paid: 0, remaining: 5500 })]), snap({ employees: [emp()], contracts: [con()], payrolls: [marked] }), opts);
    expect(plan.ops).toEqual([]);
  });

  it('sets paidAt from Data wypłaty when Pozostało is 0', () => {
    const open = pay({ paidAt: null, paidAmount: 0, remainingAmount: 5500 });
    const plan = planImport(file([prow()]), snap({ employees: [emp()], contracts: [con()], payrolls: [open] }), opts);
    expect(plan.ops[0]).toMatchObject({ op: 'updatePayroll', id: 'p1', data: { paidAt: new Date(Date.UTC(2026, 11, 1)) } });
    expect(plan.summary.unchanged).toBe(1);
  });

  it('a new unpaid row has no paidAt', () => {
    const plan = planImport(file([prow({ paid: 0, remaining: 5500 })]), snap({ employees: [emp()], contracts: [con()] }), opts);
    expect(creates(plan)[0].data.paidAt).toBeNull();
  });

  it('creates a board contract from an OZ number it does not know', () => {
    const plan = planImport(file([prow({ contractNumber: 'OZ 30/2026' })]), snap({ employees: [emp()] }), opts);
    const c = plan.ops.find((o) => o.op === 'createContract') as any;
    expect(c.data).toMatchObject({
      type: 'board_resolution', externalNumber: 'OZ 30/2026', source: 'wfirma', pit2Filed: false,
      startDate: new Date(Date.UTC(2026, 11, 1)), endDate: new Date(Date.UTC(2026, 11, 31)),
    });
    expect(creates(plan)[0].data.contractId).toBe(c.id);
  });

  it('skips a row with an unknown non-OZ contract number as unknown_contract_type', () => {
    const plan = planImport(file([prow({ contractNumber: 'UP 1/2026' })]), snap({ employees: [emp()] }), opts);
    expect(plan.ops).toEqual([]);
    expect(plan.summary.skipped).toEqual([{ reason: 'unknown_contract_type', count: 1 }]);
  });

  it('skips a row without period as no_period', () => {
    const plan = planImport(file([prow({ period: null })]), snap({ employees: [emp()], contracts: [con()] }), opts);
    expect(plan.ops).toEqual([]);
    expect(plan.summary.skipped).toEqual([{ reason: 'no_period', count: 1 }]);
  });

  it('holds an ambiguous payroll row with candidates', () => {
    const plan = planImport(file([prow()]), snap({ employees: [emp(), emp({ id: 'e2', pesel: '02070803628' })] }), opts);
    expect(plan.pending[0]).toMatchObject({ index: 0, kind: 'payroll', reason: 'ambiguous' });
    expect(plan.pending[0].candidates).toHaveLength(2);
  });

  it('first import creates one card for a person repeated over twelve months', () => {
    const rows = Array.from({ length: 12 }, (_, m) =>
      prow({ list: `1/${m + 1}/2026`, period: `2026-${String(m + 1).padStart(2, '0')}`, contractNumber: `OZ ${m + 1}/2026` }));
    const plan = planImport(file(rows), snap(), opts);
    expect(plan.ops.filter((o) => o.op === 'createEmployee')).toHaveLength(1);
    expect(creates(plan)).toHaveLength(12);
    expect(plan.summary).toMatchObject({ created: 12, cardsCreated: 1 });
  });
});
