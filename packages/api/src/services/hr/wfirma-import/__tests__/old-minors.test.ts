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

  it('two rows of one person, contract and month without a list number are not merged', () => {
    const plan = planImport(
      file([prow({ list: '' }), prow({ list: '', gross: 1000, net: 800, cost: 1000 })]),
      snap({ employees: [emp()], contracts: [con()] }), { today: TODAY },
    );
    expect(plan.ops.filter((o) => o.op === 'createPayroll')).toHaveLength(1);
    expect(plan.ops.filter((o) => o.op === 'updatePayroll')).toHaveLength(0);
    expect(plan.summary.skipped).toEqual([{ reason: 'duplicate_without_list', count: 1 }]);
  });
});
