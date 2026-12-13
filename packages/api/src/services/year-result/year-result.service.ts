/**
 * Year result orchestrator: answers "how much did I earn this year" from the
 * best available source, in a fixed order, stopping at the first one with data:
 * interim RZiS -> wFirma KPiR -> wFirma documents -> own data (KSeF + AI Budget
 * company account) -> none. Each level fails soft: an error is logged, the
 * source is reported as unavailable and the chain moves on.
 */

import { logger } from '../../utils/logger';

export interface KsefTotals {
  salesGross: number;
  salesCount: number;
  purchasesGross: number;
  purchasesCount: number;
  /** Currencies other than PLN seen on invoices; their amounts are not in the PLN totals. */
  otherCurrencies: string[];
}

export interface BankExpenses {
  totalPln: number;
  count: number;
  otherCurrencies: string[];
}

export interface YearResultSources {
  interim(userId: string, year: number): Promise<{ netResult: number | null; revenue: number | null; periodTo: string } | null>;
  /** True only when the user has their own wFirma credentials. */
  wfirmaConnected(userId: string): Promise<boolean>;
  /** KPiR income and expense summed over the year. */
  kpir(userId: string, year: number): Promise<{ income: number; expense: number }>;
  documents(userId: string, year: number): Promise<{ revenue: number; expenses: number }>;
  ksef(userId: string, year: number): Promise<KsefTotals>;
  /** null when there is no AI Budget company account. */
  companyExpenses(userId: string, year: number): Promise<BankExpenses | null>;
}

export type YearResultSource = 'rzis' | 'kpir' | 'documents' | 'ksef' | 'ai_budget';

export type YearResult = { year: number; unavailable: YearResultSource[] } & (
  | { level: 'rzis'; netResult: number; revenue: number | null; asOf: string }
  | { level: 'kpir'; income: number; expense: number; result: number }
  | { level: 'documents'; revenue: number; expenses: number; result: number }
  | { level: 'own_data'; ksef: KsefTotals | null; bank: BankExpenses | null }
  | { level: 'none' }
);

const round2 = (n: number) => Math.round(n * 100) / 100;

export class YearResultService {
  constructor(private readonly sources: YearResultSources) {}

  async estimate(userId: string, year: number): Promise<YearResult> {
    const unavailable: YearResultSource[] = [];
    const attempt = async <T>(source: YearResultSource, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (error) {
        logger.warn('Year result source unavailable', { userId, year, source, error });
        unavailable.push(source);
        return undefined;
      }
    };
    const base = { year, unavailable };

    const interim = await attempt('rzis', () => this.sources.interim(userId, year));
    if (interim && interim.netResult !== null) {
      return { ...base, level: 'rzis', netResult: interim.netResult, revenue: interim.revenue, asOf: interim.periodTo };
    }

    const connected = await attempt('kpir', () => this.sources.wfirmaConnected(userId));
    if (connected) {
      const kpir = await attempt('kpir', () => this.sources.kpir(userId, year));
      if (kpir && (kpir.income !== 0 || kpir.expense !== 0)) {
        return { ...base, level: 'kpir', income: round2(kpir.income), expense: round2(kpir.expense), result: round2(kpir.income - kpir.expense) };
      }
      const docs = await attempt('documents', () => this.sources.documents(userId, year));
      if (docs && (docs.revenue !== 0 || docs.expenses !== 0)) {
        return { ...base, level: 'documents', revenue: round2(docs.revenue), expenses: round2(docs.expenses), result: round2(docs.revenue - docs.expenses) };
      }
    }

    const [ksef, bank] = await Promise.all([
      attempt('ksef', () => this.sources.ksef(userId, year)),
      attempt('ai_budget', () => this.sources.companyExpenses(userId, year)),
    ]);
    const ksefData = ksef && (ksef.salesCount + ksef.purchasesCount > 0 || ksef.otherCurrencies.length > 0) ? ksef : null;
    const bankData = bank && (bank.count > 0 || bank.otherCurrencies.length > 0) ? bank : null;
    if (ksefData || bankData) {
      return { ...base, level: 'own_data', ksef: ksefData, bank: bankData };
    }

    return { ...base, level: 'none' };
  }
}
