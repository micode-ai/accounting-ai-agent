/**
 * Financial Summary Formatter
 * Formats document-based financial totals for the AI tool result
 */

import { FinancialData } from '../../../types/wfirma.types';

export function formatFinancialData(data: FinancialData): string {
  const formatNumber = (n: number) => n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `Document totals for ${data.year} from wFirma (net, PLN):
- Sales (net, ${data.salesDocuments} sales documents): ${formatNumber(data.revenue)} PLN
- Booked expenses (net, ${data.expenseDocuments} expense documents): ${formatNumber(data.expenses)} PLN
- Sales minus expenses: ${formatNumber(data.profit)} PLN

IMPORTANT for the answer:
- This is NOT the accounting profit or loss: payroll, depreciation, ZUS and manual postings are not included. Call it "sales minus booked expenses", not profit or income earned. For the actual year-to-date result use get_current_result (the uploaded wFirma interim RZiS).
- Tax, VAT, PIT and ZUS payments are not part of this data. Do not say they were unpaid or zero.`;
}
