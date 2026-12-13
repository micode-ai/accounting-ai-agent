/**
 * Reference values computed by hand from the statutory rules (2026 figures):
 * ZUS rounded to grosze, tax base and tax advance rounded to full zloty.
 */
import {
  calculateEmploymentPayroll,
  calculateMandatePayroll,
  calculateWorkContractPayroll,
  calculateBoardResolutionPayroll,
  calculateDividendPayroll,
} from '../payroll-calculator';
import { TAX_CONFIG_2026 as C } from '../tax-config';

describe('calculateEmploymentPayroll (umowa o prace)', () => {
  it('5000 gross: the well-known 3738.19 net and 6024.00 employer cost', () => {
    const r = calculateEmploymentPayroll(5000, C, 0);
    expect(r.zusEmployee).toEqual({ emerytalne: 488, rentowe: 75, chorobowe: 122.5, zdrowotne: 388.31, total: 1073.81 });
    expect(r.taxBase).toBe(4065);
    expect(r.incomeTax).toBe(188);
    expect(r.net).toBe(3738.19);
    expect(r.zusEmployer).toEqual({ emerytalne: 488, rentowe: 325, wypadkowe: 83.5, fp: 122.5, fgsp: 5, total: 1024 });
    expect(r.totalEmployerCost).toBe(6024);
  });

  it('above 10 000 a month stays at 12% while the year-to-date tax base is under 120 000', () => {
    const r = calculateEmploymentPayroll(15000, C, 0, { ytdTaxBase: 0 });
    expect(r.taxBase).toBe(12694);
    expect(r.incomeTax).toBe(1223); // 12694 * 12% - 300
  });

  it('the month that crosses 120 000 taxes only the excess at 32%', () => {
    const r = calculateEmploymentPayroll(15000, C, 0, { ytdTaxBase: 110000 });
    expect(r.incomeTax).toBe(1762); // 10000 * 12% + 2694 * 32% - 300
  });

  it('after the threshold the whole month is at 32%', () => {
    const r = calculateEmploymentPayroll(15000, C, 0, { ytdTaxBase: 125000 });
    expect(r.incomeTax).toBe(3762); // 12694 * 32% - 300
  });

  it('without PIT-2 the monthly 300 zl reduction is not applied', () => {
    const r = calculateEmploymentPayroll(5000, C, 0, { pit2: false });
    expect(r.incomeTax).toBe(488); // 4065 * 12%
  });
});

describe('calculateBoardResolutionPayroll (uchwala / powolanie)', () => {
  it('10 000: health 9% of gross, KUP 250, 12% advance minus 300', () => {
    const r = calculateBoardResolutionPayroll(10000, C);
    expect(r.zusEmployee.zdrowotne).toBe(900);
    expect(r.taxBase).toBe(9750);
    expect(r.incomeTax).toBe(870);
    expect(r.net).toBe(8230);
    expect(r.totalEmployerCost).toBe(10000);
  });

  it('the advance stays 12% above 10 000 a month (no 32% for art. 13 pkt 7)', () => {
    const r = calculateBoardResolutionPayroll(15000, C);
    expect(r.incomeTax).toBe(1470); // 14750 * 12% - 300
    expect(r.net).toBe(12180);
  });

  it('without PIT-2 the reduction is not applied', () => {
    expect(calculateBoardResolutionPayroll(10000, C, { pit2: false }).incomeTax).toBe(1170);
  });
});

describe('calculateMandatePayroll (umowa zlecenie)', () => {
  it('3000 at 20% KUP: KUP is computed after the employee social ZUS', () => {
    const r = calculateMandatePayroll(3000, C, 0.2, { pit2: false });
    expect(r.zusEmployee).toEqual({ emerytalne: 292.8, rentowe: 45, chorobowe: 73.5, zdrowotne: 232.98, total: 644.28 });
    expect(r.taxBase).toBe(2071); // 3000 - 411.30 - 517.74
    expect(r.incomeTax).toBe(249);
    expect(r.net).toBe(2106.72);
  });

  it('with PIT-2 the advance is reduced and floored at zero', () => {
    expect(calculateMandatePayroll(3000, C, 0.2, { pit2: true }).incomeTax).toBe(0);
  });

  it('the advance stays 12% for large amounts (no 32% for art. 13 pkt 8)', () => {
    const r = calculateMandatePayroll(20000, C, 0.2, { pit2: false });
    expect(r.incomeTax).toBe(Math.round(r.taxBase * 0.12));
  });
});

describe('calculateWorkContractPayroll (umowa o dzielo)', () => {
  it('2000 at 50% KUP without PIT-2', () => {
    const r = calculateWorkContractPayroll(2000, C, 0.5, { pit2: false });
    expect(r.taxBase).toBe(1000);
    expect(r.incomeTax).toBe(120);
    expect(r.net).toBe(1880);
    expect(r.totalEmployerCost).toBe(2000);
  });

  it('the advance stays 12% for large amounts', () => {
    const r = calculateWorkContractPayroll(30000, C, 0.2, { pit2: false });
    expect(r.taxBase).toBe(24000);
    expect(r.incomeTax).toBe(2880);
  });
});

describe('calculateDividendPayroll (dywidenda)', () => {
  it('19% rounded to full zloty', () => {
    expect(calculateDividendPayroll(20000, C).incomeTax).toBe(3800);
    expect(calculateDividendPayroll(1234.56, C).incomeTax).toBe(235); // 234.57 -> 235
  });
});

describe('calculateMandatePayroll annual ZUS cap', () => {
  it('stops emerytalne and rentowe once the year-to-date base reached the cap', () => {
    const r = calculateMandatePayroll(30000, C, 0.2, { pit2: false, ytdIncome: C.zusAnnualLimit });
    expect(r.zusEmployee.emerytalne).toBe(0);
    expect(r.zusEmployee.rentowe).toBe(0);
    expect(r.zusEmployer.emerytalne).toBe(0);
    expect(r.zusEmployee.chorobowe).toBe(735);
  });
});
