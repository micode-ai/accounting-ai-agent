import { netInPln, summarizeExpenses, summarizeSales } from './financial.service';
import { formatFinancialData } from '../ai-chat/formatters/financial.formatter';

describe('financial summary calculation', () => {
  describe('summarizeSales', () => {
    it('uses net amounts, not gross', () => {
      const result = summarizeSales([{ type: 'normal', netto: '1000.00', brutto: '1230.00', total: '1230.00' }]);
      expect(result.revenue).toBe(1000);
    });

    it('skips PK ledger entries, proforma and offers', () => {
      const result = summarizeSales([
        { type: 'normal', netto: '100' },
        { type: 'ledger_accounting_command', netto: '5000' },
        { type: 'proforma', netto: '700' },
        { type: 'offer', netto: '800' },
      ]);
      expect(result).toEqual({ revenue: 100, count: 1, skipped: 3 });
    });

    it('includes bills, receipts and signed corrections', () => {
      const result = summarizeSales([
        { type: 'bill', netto: '200' },
        { type: 'receipt_fiscal_normal', netto: '50' },
        { type: 'correction', netto: '-30' },
      ]);
      expect(result.revenue).toBe(220);
      expect(result.count).toBe(3);
    });
  });

  describe('summarizeExpenses', () => {
    it('sums net booked expenses and skips drafts and no-effect documents', () => {
      const result = summarizeExpenses([
        { netto: '300', brutto: '369', accounting_effect: 'kpir_and_vat' },
        { netto: '100', accounting_effect: 'nothing' },
        { netto: '50', draft: '1' },
      ]);
      expect(result).toEqual({ expenses: 300, count: 1, skipped: 2 });
    });
  });

  describe('netInPln', () => {
    it('converts foreign currency at the document rate', () => {
      expect(netInPln({ netto: '100', currency: 'EUR', price_currency_exchange: '4.25' })).toBe(425);
    });

    it('keeps PLN amounts as they are', () => {
      expect(netInPln({ netto: '100', currency: 'PLN' })).toBe(100);
    });
  });

  describe('formatFinancialData', () => {
    const text = formatFinancialData({
      year: 2026,
      revenue: 25538,
      expenses: 0,
      profit: 25538,
      salesDocuments: 10,
      expenseDocuments: 0,
      skippedDocuments: 4,
    });

    it('does not present taxes or ZUS as zero / unpaid', () => {
      expect(text).not.toMatch(/(Tax|VAT|PIT|ZUS) Paid: 0/);
      expect(text).toMatch(/Do not say they were unpaid/);
    });

    it('says the figure is not the accounting result and points to get_current_result', () => {
      expect(text).toMatch(/NOT the accounting profit or loss/);
      expect(text).toMatch(/get_current_result/);
    });
  });
});
