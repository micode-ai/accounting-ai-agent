import { calculateForContract } from '../../payroll-calculator';
import { getTaxConfig } from '../../tax-config';
import { reconcileItems, ytdComplete, ytdFromRows } from '../reconcile';
import { contract, d, months, row, snap } from '../test-helpers/snapshot';

const cfg = getTaxConfig(2026);
const calc = (gross: number, ytd = { income: 0, taxBase: 0 }) => calculateForContract('employment', gross, cfg, 0.2, true, ytd);
const social = (c: ReturnType<typeof calc>) => Math.round((c.zusEmployee.emerytalne + c.zusEmployee.rentowe + c.zusEmployee.chorobowe) * 100) / 100;

/** A January wFirma row equal to our calculation, with overrides. */
function wf(over: Partial<ReturnType<typeof row>> = {}, period = '2026-01') {
  const c = calc(5000);
  return row(period, {
    source: 'wfirma', externalList: `1/${Number(period.slice(5))}/2026`, grossAmount: 5000,
    incomeTax: c.incomeTax, zusEmployeeTotal: social(c), netAmount: c.net, taxBase: null, ...over,
  });
}
const base = (rows: ReturnType<typeof row>[], extra = {}) => snap({ contracts: [contract()], payrolls: rows, ...extra });

describe('reconciliation', () => {
  it('matching wfirma row gives no item', () => {
    const c = calc(5000);
    expect(reconcileItems(base([wf({ incomeTax: c.incomeTax + 0.5, netAmount: c.net - 0.5 })]))).toEqual([]);
  });

  it('tax off by more than 1 zl is flagged', () => {
    const c = calc(5000);
    const items = reconcileItems(base([wf({ incomeTax: c.incomeTax + 1.01, netAmount: c.net })]));
    expect(items).toEqual([expect.objectContaining({
      key: 'reconciliation:e1:c1:2026-01', type: 'reconciliation', severity: 'normal',
      mismatches: [{ field: 'tax', wfirma: c.incomeTax + 1.01, ours: c.incomeTax }],
    })]);
    expect(reconcileItems(base([wf({ incomeTax: c.incomeTax + 1 })]))).toEqual([]);
  });

  it('zus pracownika matches social or social plus health', () => {
    const c = calc(5000);
    expect(reconcileItems(base([wf({ zusEmployeeTotal: social(c) })]))).toEqual([]);
    expect(reconcileItems(base([wf({ zusEmployeeTotal: c.zusEmployee.total })]))).toEqual([]);
    const off = reconcileItems(base([wf({ zusEmployeeTotal: social(c) + 40 })]));
    expect(off[0].mismatches).toEqual([{ field: 'zusEmployee', wfirma: social(c) + 40, ours: social(c) }]);
  });

  it('null fields are not compared', () => {
    const c = calc(5000);
    const items = reconcileItems(base([wf({ incomeTax: null, zusEmployeeTotal: null, netAmount: c.net + 50 })]));
    expect(items[0].mismatches).toEqual([{ field: 'net', wfirma: c.net + 50, ours: c.net }]);
  });

  it('skips', () => {
    const bad = { netAmount: 1 };
    const sick = (type: 'sick_leave' | 'maternity') => ({ absences: [{ employeeId: 'e1', type, startDate: d(2026, 1, 10), endDate: d(2026, 1, 12) }] });
    expect(reconcileItems(base([wf(bad)], sick('sick_leave')))).toEqual([]);
    expect(reconcileItems(base([wf(bad)], sick('maternity')))).toEqual([]);
    expect(reconcileItems(base([wf(bad)], { contracts: [contract({ type: 'dividend' })] }))).toEqual([]);
    expect(reconcileItems(base([wf(bad)], { contracts: [] }))).toEqual([]);
    expect(reconcileItems(base([wf({}, '2026-01'), wf(bad, '2026-03')]))).toEqual([]);
    expect(reconcileItems(base([wf(bad)], { mutedEmployeeIds: ['e1'] }))).toEqual([]);
    expect(reconcileItems(base([wf({ ...bad, source: 'calculated' })]))).toEqual([]);
  });

  it('january has complete ytd', () => {
    expect(ytdComplete(snap({ contracts: [contract()] }), 'e1', '2027-01')).toBe(true);
  });

  it('ytd starts at first contract', () => {
    const s = base(months(5, 7).map((p) => row(p)), { contracts: [contract({ startDate: d(2026, 5, 1) })] });
    expect(ytdComplete(s, 'e1', '2026-08')).toBe(true);
    expect(ytdComplete(base(months(5, 6).map((p) => row(p)), { contracts: [contract({ startDate: d(2026, 5, 1) })] }), 'e1', '2026-08')).toBe(false);
  });

  it('month total per contract', () => {
    const c = calc(6000);
    const r1 = wf({ grossAmount: 4000, incomeTax: null, zusEmployeeTotal: null, netAmount: 2000 });
    const r2 = wf({ grossAmount: 2000, externalList: '2/1/2026', incomeTax: null, zusEmployeeTotal: null, netAmount: c.net - 2000 });
    expect(reconcileItems(base([r1, r2]))).toEqual([]);
  });

  it('ytd uses earlier rows', () => {
    const jan = row('2026-01', { source: 'calculated', grossAmount: 5000, taxBase: 4064 });
    const febC = row('2026-02', { source: 'wfirma', grossAmount: 6000, zusEmployeeTotal: 822.6, taxBase: null });
    const s = base([jan, febC]);
    expect(ytdFromRows(s, 'e1', '2026-03')).toEqual({ income: 11000, taxBase: 4064 + 6000 - 822.6 });
    const ytd = ytdFromRows(s, 'e1', '2026-03');
    const c = calc(5000, ytd);
    const mar = row('2026-03', { source: 'wfirma', externalList: '1/3/2026', grossAmount: 5000, incomeTax: c.incomeTax, zusEmployeeTotal: social(c), netAmount: c.net, taxBase: null });
    expect(reconcileItems(base([jan, febC, mar])).map((i) => i.period)).not.toContain('2026-03');
  });
});

describe('reconciliation cost rate', () => {
  it('a zero cost rate is read like our own calculation (20%)', () => {
    const c = calculateForContract('mandate_contract', 5000, cfg, 0.2, true, { income: 0, taxBase: 0 });
    const r = row('2026-01', { source: 'wfirma', externalList: '1/1/2026', grossAmount: 5000, incomeTax: c.incomeTax, zusEmployeeTotal: null, netAmount: c.net, taxBase: null });
    expect(reconcileItems(snap({ contracts: [contract({ type: 'mandate_contract', costDeductionRate: 0 })], payrolls: [r] }))).toEqual([]);
  });
});
