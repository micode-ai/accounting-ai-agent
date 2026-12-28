/**
 * wFirma Financial Service
 *
 * Builds document-based yearly totals: net sales from sales documents and net
 * booked costs from the expenses module. This is NOT the accounting result
 * (no payroll, depreciation, ZUS or manual postings); the authoritative
 * year-to-date result comes from the uploaded wFirma interim RZiS
 * (`get_current_result`).
 */

import { logger } from '../../utils/logger';
import { FinancialData } from '../../types/wfirma.types';
import { WFirmaClient } from './client';
import { WFirmaError } from './errors';

/**
 * wFirma document types that are sales revenue. Everything else returned by
 * /invoices/find is skipped: proforma and offers are not sales, and
 * `ledger_accounting_command` rows are PK bookkeeping entries mixed into the
 * same endpoint. Corrections carry the signed net difference.
 */
const REVENUE_TYPES = new Set([
  'normal',
  'margin',
  'bill',
  'correction',
  'receipt_normal',
  'receipt_fiscal_normal',
  'receipt_bill',
  'receipt_fiscal_bill',
  'income_normal',
  'income_bill',
]);

const PAGE_SIZE = 500;
const MAX_PAGES = 20;

type Row = Record<string, any>;

/** Net amount of a document in PLN (foreign currency converted at the document's rate). */
export function netInPln(doc: Row): number {
  const net = parseFloat(doc.netto ?? '0') || 0;
  const currency = doc.currency || 'PLN';
  if (currency === 'PLN') return net;
  const rate = parseFloat(doc.price_currency_exchange ?? '0');
  return rate > 0 ? net * rate : net;
}

/** Unwrap wFirma's list shape: `{ key: { item } }`, `{ item: [...] }` or `{ item: {...} }`. */
function unwrapList(container: Row | undefined, itemKey: string): Row[] {
  if (!container) return [];
  const direct = container[itemKey];
  if (Array.isArray(direct)) return direct;
  if (direct) return [direct];
  const rows: Row[] = [];
  for (const key in container) {
    if (!isNaN(Number(key)) && container[key]?.[itemKey]) rows.push(container[key][itemKey]);
  }
  return rows;
}

export function summarizeSales(invoices: Row[]): { revenue: number; count: number; skipped: number } {
  let revenue = 0;
  let count = 0;
  let skipped = 0;
  for (const inv of invoices) {
    if (!REVENUE_TYPES.has(inv.type) || inv.disposaldate_empty === '1') {
      skipped++;
      continue;
    }
    revenue += netInPln(inv);
    count++;
  }
  return { revenue, count, skipped };
}

export function summarizeExpenses(expenses: Row[]): { expenses: number; count: number; skipped: number } {
  let total = 0;
  let count = 0;
  let skipped = 0;
  for (const exp of expenses) {
    // Drafts and documents booked with no accounting effect are not costs.
    if (exp.draft === '1' || exp.accounting_effect === 'nothing') {
      skipped++;
      continue;
    }
    total += netInPln(exp);
    count++;
  }
  return { expenses: total, count, skipped };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export class WFirmaFinancialService {
  constructor(private readonly client: WFirmaClient) {}

  /**
   * Document-based financial totals for a year.
   */
  async getFinancialData(year: number): Promise<FinancialData> {
    logger.info('Fetching financial data from wFirma', { year });

    const dateFrom = `${year}-01-01`;
    const dateTo = `${year}-12-31`;

    const [invoices, expenses] = await Promise.all([
      this.fetchAll('invoices', 'invoice', dateFrom, dateTo),
      this.fetchAll('expenses', 'expense', dateFrom, dateTo),
    ]);

    const sales = summarizeSales(invoices);
    const costs = summarizeExpenses(expenses);

    const financialData: FinancialData = {
      year,
      revenue: round2(sales.revenue),
      expenses: round2(costs.expenses),
      profit: round2(sales.revenue - costs.expenses),
      salesDocuments: sales.count,
      expenseDocuments: costs.count,
      skippedDocuments: sales.skipped + costs.skipped,
    };

    logger.info('Successfully fetched financial data from wFirma', {
      year,
      salesDocuments: sales.count,
      expenseDocuments: costs.count,
      skippedDocuments: financialData.skippedDocuments,
    });

    return financialData;
  }

  private async fetchAll(
    module: 'invoices' | 'expenses',
    itemKey: 'invoice' | 'expense',
    dateFrom: string,
    dateTo: string,
  ): Promise<Row[]> {
    const all: Row[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const rows = await this.client.withRetry(async () => {
        const response = await this.client.apiClient.request({
          method: 'GET',
          url: `/${module}/find`,
          params: this.client.buildQueryParams(),
          data: {
            api: {
              [module]: {
                parameters: {
                  conditions: this.client.buildConditions([
                    this.client.buildDateCondition('date', 'ge', dateFrom),
                    this.client.buildDateCondition('date', 'le', dateTo),
                  ]),
                  limit: PAGE_SIZE,
                  page,
                },
              },
            },
          },
        });

        const data = response.data;
        if (data.status?.code !== 'OK') {
          throw new WFirmaError('WFIRMA_API_ERROR', `Failed to fetch ${module} for financial data`, data.status);
        }
        return unwrapList(data[module], itemKey);
      });

      all.push(...rows);
      if (rows.length < PAGE_SIZE) return all;
    }
    logger.warn('Financial data hit the page cap; totals may be incomplete', { module, pages: MAX_PAGES });
    return all;
  }
}
