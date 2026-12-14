import { parseHrFile } from '../parse';
import { planImport } from '../planner';
import type { PayrollRow, ParsedHrFile } from '../types';
import { xlsx, PAYROLL_HEADERS, payrollRow } from '../test-helpers/fixtures';
import { emp, con, snap } from '../test-helpers/snapshot';

const TODAY = new Date(Date.UTC(2027, 2, 15));
const prow = (o: Partial<PayrollRow> = {}): PayrollRow => ({
  person: 'Kowalski Jan', paidDate: new Date(Date.UTC(2026, 11, 1)), list: '1/12/2026', contractNumber: 'OZ 21/2026',
  period: '2026-12', paid: 5500, remaining: 0, net: 5500, gross: 6924.18, cost: 6924.18, bonus: 0, tax: null,
  zusEmployee: null, zusEmployer: null, ...o,
});
const file = (rows: PayrollRow[]): ParsedHrFile => ({ kind: 'payroll', rows, hasTax: false, hasZus: false });

async function payrollOf(cells: Record<string, unknown>, headers = PAYROLL_HEADERS) {
  const parsed = await parseHrFile(await xlsx(headers, [payrollRow(cells, headers)]), 'Tabela_01012027.xlsx');
  if (parsed.kind !== 'payroll') throw new Error('not payroll');
  return parsed.rows[0];
}

describe('wFirma import — old minors', () => {
  it('reads both number styles: the last separator is the decimal one', async () => {
    expect((await payrollOf({ 'Brutto': '1,234.56' })).gross).toBe(1234.56);
    expect((await payrollOf({ 'Brutto': '1.234,56' })).gross).toBe(1234.56);
    expect((await payrollOf({ 'Brutto': '1 234,56 zł' })).gross).toBe(1234.56);
    expect((await payrollOf({ 'Brutto': '1,234,567.5' })).gross).toBe(1234567.5);
    expect((await payrollOf({ 'Brutto': '1,5' })).gross).toBe(1.5);
    // One kind of separator in groups of three is thousands (amounts in zł have two decimals).
    expect((await payrollOf({ 'Brutto': '1.234' })).gross).toBe(1234);
    expect((await payrollOf({ 'Brutto': '1,234' })).gross).toBe(1234);
    expect((await payrollOf({ 'Brutto': '1.234.567' })).gross).toBe(1234567);
    expect((await payrollOf({ 'Brutto': '1,234,567' })).gross).toBe(1234567);
    expect((await payrollOf({ 'Brutto': '-1 234,56' })).gross).toBe(-1234.56);
    expect((await payrollOf({ 'Brutto': '12,50' })).gross).toBe(12.5);
  });

  it('an empty tax or ZUS cell is not in the file, not 0', async () => {
    const headers = [...PAYROLL_HEADERS, 'Podatek', 'ZUS pracownika', 'ZUS płatnika'];
    const row = await payrollOf({ 'Podatek': null, 'ZUS pracownika': '', 'ZUS płatnika': null }, headers);
    expect(row).toMatchObject({ tax: null, zusEmployee: null, zusEmployer: null });
    const filled = await payrollOf({ 'Podatek': 801, 'ZUS pracownika': 0, 'ZUS płatnika': 120 }, headers);
    expect(filled).toMatchObject({ tax: 801, zusEmployee: 0, zusEmployer: 120 });
  });

  it('a board contract created from a past payroll row stays active (open-ended)', () => {
    const plan = planImport(file([prow({ contractNumber: 'OZ 30/2026' })]), snap({ employees: [emp()] }), { today: TODAY });
    const c = plan.ops.find((o) => o.op === 'createContract') as any;
    expect(c.data).toMatchObject({ endDate: null, status: 'active' });
  });

  it('rows of one person, contract and month without a list number are all held back, in any order', () => {
    for (const rows of [
      [prow({ list: '' }), prow({ list: '', gross: 1000, net: 800, cost: 1000 })],
      [prow({ list: '', gross: 1000, net: 800, cost: 1000 }), prow({ list: '' })],
    ]) {
      const plan = planImport(file(rows), snap({ employees: [emp()], contracts: [con()] }), { today: TODAY });
      expect(plan.ops.filter((o) => o.op === 'createPayroll' || o.op === 'updatePayroll')).toHaveLength(0);
      expect(plan.summary.skipped).toEqual([{ reason: 'duplicate_without_list', count: 2 }]);
    }
  });

  it('a single row without a list number is imported as before', () => {
    const plan = planImport(file([prow({ list: '' })]), snap({ employees: [emp()], contracts: [con()] }), { today: TODAY });
    expect(plan.ops.filter((o) => o.op === 'createPayroll')).toHaveLength(1);
  });

  it('a file whose tax column is there but empty in a row still reports missing tax', () => {
    const f2: ParsedHrFile = { kind: 'payroll', rows: [prow({ tax: null, zusEmployee: 100 })], hasTax: true, hasZus: true };
    expect(planImport(f2, snap({ employees: [emp()], contracts: [con()] }), { today: TODAY }).summary.missingTaxZus).toBe(true);
    const f3: ParsedHrFile = { kind: 'payroll', rows: [prow({ tax: 0, zusEmployee: 0 })], hasTax: true, hasZus: true };
    expect(planImport(f3, snap({ employees: [emp()], contracts: [con()] }), { today: TODAY }).summary.missingTaxZus).toBe(false);
  });
});
