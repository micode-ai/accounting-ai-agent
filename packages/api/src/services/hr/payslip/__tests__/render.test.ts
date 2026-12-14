import { renderPayslips } from '../render';
import { buildPayslipView, type PayslipRecord, type PayslipView } from '../view';

const pages = (buf: Buffer) => (buf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length;

const RECORD: PayslipRecord = {
  id: '0b9f2c1e-0000-4000-8000-000000000001', period: '2026-11', source: 'calculated', externalList: '',
  grossAmount: 5000, bonuses: 500, deductions: 100,
  zusEmerytalne: 488, zusRentowe: 75, zusChorobowe: 122.5, zusZdrowotne: 388.31,
  zusEmerytalneEmployer: 488, zusRentoweEmployer: 325, zusWypadkowe: 83.5, zusFP: 122.5, zusFGSP: 5,
  zusEmployeeTotal: null, zusEmployerTotal: null, taxBase: 4064, incomeTax: 300,
  netAmount: 3626.19, totalEmployerCost: 6024, paidAmount: null, remainingAmount: null, paidAt: new Date(2026, 11, 10),
  employee: { firstName: 'Anna', lastName: 'Testowa' }, contract: { type: 'employment' },
};
const GEN = new Date(2026, 11, 14);
const view = (r: PayslipRecord = RECORD, name = 'Firma Testowa Sp. z o.o.', inc = true): PayslipView =>
  buildPayslipView(r, { name, nip: '5260250274' }, { includeEmployerCost: inc, generatedAt: GEN });

describe('renderPayslips', () => {
  it('one payslip is one A4 page', async () => {
    const buf = await renderPayslips([view()], { compress: false });
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pages(buf)).toBe(1);
    expect(buf.toString('latin1')).toContain('/MediaBox [0 0 595.28 841.89]');
  });

  it('month file has one page per view', async () => {
    expect(pages(await renderPayslips([view(), view(), view()], { compress: false }))).toBe(3);
  });

  it('long names stay on one page', async () => {
    const long = 'Ł'.repeat(100) + 'ą'.repeat(100);
    const r = { ...RECORD, employee: { firstName: long, lastName: long } };
    expect(pages(await renderPayslips([view(r, long, true)], { compress: false }))).toBe(1);
  });

  it('wfirma view with brak w pliku renders', async () => {
    const nulls = Object.fromEntries(Object.keys(RECORD).filter((k) => /^zus|taxBase|incomeTax|paid|remaining/.test(k)).map((k) => [k, null]));
    const r = { ...RECORD, ...nulls, source: 'wfirma', externalList: '1/11/2026', totalEmployerCost: null } as PayslipRecord;
    expect(pages(await renderPayslips([view(r)], { compress: false }))).toBe(1);
  });

  it('empty list is rejected', async () => {
    await expect(renderPayslips([])).rejects.toThrow('no_pages');
  });

  it('long names wrap without overlapping other text', async () => {
    const legal = 'Przedsiębiorstwo Handlowo-Usługowe Testowe Spółka z ograniczoną odpowiedzialnością spółka komandytowa';
    const r = { ...RECORD, employee: { firstName: 'Małgorzata-Aleksandra', lastName: 'Testowa-Przykładowa-Wiśniewska-Kowalczyk' } };
    const partial = { ...r, source: 'wfirma', externalList: '1/11/2026', paidAt: null, paidAmount: 12345.67, remainingAmount: 12345.67 } as PayslipRecord;
    for (const rec of [r, partial]) {
      const buf = await renderPayslips([view(rec, legal, true)], { compress: false });
      const ys = [...new Set([...buf.toString('latin1').matchAll(/1 0 0 1 [\d.]+ ([\d.]+) Tm/g)].map((m) => Number(m[1])))].sort((a, b) => b - a);
      for (let i = 1; i < ys.length; i++) expect(ys[i - 1] - ys[i]).toBeGreaterThanOrEqual(8);
      expect(pages(buf)).toBe(1);
    }
  });
});
