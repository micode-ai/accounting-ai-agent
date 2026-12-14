/**
 * Real data sources for the year result orchestrator.
 */

import type { PrismaClient } from '@prisma/client';
import type { CredentialsService } from '../credentials.service';
import type { FinancialStatementService } from '../financial-statements/financial-statement.service';
import type { WFirmaCacheService } from '../wfirma-cache.service';
import { knownNoKpir, readKpir } from './kpir-none';
import type { WFirmaIntegrationService } from '../wfirma';
import type { FinancialData } from '../../types/wfirma.types';
import type { YearResultSources } from './year-result.service';

export interface YearResultSourceDeps {
  statements: Pick<FinancialStatementService, 'getLatestInterim'>;
  credentials: Pick<CredentialsService, 'getWFirmaCredentials'>;
  wfirmaFor(userId: string): Promise<Pick<WFirmaIntegrationService, 'getTaxRegisters' | 'getFinancialData'>>;
  cache: Pick<WFirmaCacheService, 'getCachedData' | 'cacheData'>;
  prisma: {
    kSeFInvoiceStatus: Pick<PrismaClient['kSeFInvoiceStatus'], 'findMany'>;
    aiBudgetExpense: Pick<PrismaClient['aiBudgetExpense'], 'findMany'>;
  };
  /** The AI Budget company account; null when AI Budget is not configured or connected. */
  companyAccount(userId: string): Promise<{ id: string } | null>;
  /** False when the user's plan has no wFirma requests left. */
  canCallWFirma?(userId: string): Promise<boolean>;
  /** Usage tracking for a real wFirma request. */
  onWFirmaCall?(userId: string): Promise<void>;
}

/** KSeF statuses that mean the invoice exists in KSeF. */
const KSEF_COUNTED_STATUSES = ['sent', 'accepted', 'completed'] as const;

const yearRange = (year: number) => ({
  gte: new Date(`${year}-01-01T00:00:00Z`),
  lt: new Date(`${year + 1}-01-01T00:00:00Z`),
});

const num = (v: unknown) => Number(v ?? 0) || 0;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function createYearResultSources(deps: YearResultSourceDeps): YearResultSources {
  const tracked = async (userId: string) => {
    if (deps.canCallWFirma && !(await deps.canCallWFirma(userId))) {
      throw new Error('wFirma plan limit reached');
    }
    await deps.onWFirmaCall?.(userId);
    return deps.wfirmaFor(userId);
  };

  return {
    async interim(userId, year) {
      const s = await deps.statements.getLatestInterim(userId, year);
      if (!s) return null;
      return { netResult: s.metrics.netResult, revenue: s.metrics.revenue, periodTo: s.periodTo };
    },

    async wfirmaConnected(userId) {
      // Not the presence of a service: the factory falls back to an env-configured default account.
      return (await deps.credentials.getWFirmaCredentials(userId)) !== null;
    },

    async kpir(userId, year) {
      const empty = { income: 0, expense: 0 };
      const companyId = (await deps.credentials.getWFirmaCredentials(userId))?.companyId ?? null;
      if (await knownNoKpir(deps.cache, userId, companyId, year)) return empty;
      const wf = await tracked(userId);
      return readKpir(deps.cache, userId, companyId, year, empty, async () => {
        const { sums, totalSums } = await wf.getTaxRegisters({ year });
        // Same rule as get_tax_registers: the last year-to-date total row wins.
        const last = totalSums?.[totalSums.length - 1];
        if (last) return { income: num(last.income), expense: num(last.expense) };
        return sums.reduce(
          (acc, s) => ({ income: acc.income + num(s.income), expense: acc.expense + num(s.expense) }),
          empty,
        );
      });
    },

    async documents(userId, year) {
      const key = `financial_v2_${year}`;
      const cached = await deps.cache.getCachedData<FinancialData>(userId, 'financial', key);
      if (cached) return { revenue: cached.revenue, expenses: cached.expenses };
      const wf = await tracked(userId);
      const data = await wf.getFinancialData(year);
      await deps.cache.cacheData(userId, 'financial', key, data);
      return { revenue: data.revenue, expenses: data.expenses };
    },

    async ksef(userId, year) {
      const rows = await deps.prisma.kSeFInvoiceStatus.findMany({
        where: { userId, invoiceDate: yearRange(year), status: { in: [...KSEF_COUNTED_STATUSES] } },
        select: { direction: true, totalGross: true, currency: true },
      });
      const totals = { salesGross: 0, salesCount: 0, purchasesGross: 0, purchasesCount: 0 };
      const other = new Set<string>();
      for (const r of rows) {
        const currency = r.currency || 'PLN';
        if (currency !== 'PLN') {
          other.add(currency);
          continue;
        }
        if (r.direction === 'received') {
          totals.purchasesGross += num(r.totalGross);
          totals.purchasesCount++;
        } else {
          totals.salesGross += num(r.totalGross);
          totals.salesCount++;
        }
      }
      return {
        ...totals,
        salesGross: round2(totals.salesGross),
        purchasesGross: round2(totals.purchasesGross),
        otherCurrencies: [...other].sort(),
      };
    },

    async companyExpenses(userId, year) {
      const account = await deps.companyAccount(userId);
      if (!account) return null;
      const rows = await deps.prisma.aiBudgetExpense.findMany({
        where: { accountId: account.id, date: yearRange(year), isDebt: false, isSplitReceivable: false },
        select: { amount: true, currency: true },
      });
      let totalPln = 0;
      let count = 0;
      const other = new Set<string>();
      for (const r of rows) {
        if (r.currency === 'PLN') {
          totalPln += num(r.amount);
          count++;
        } else {
          other.add(r.currency);
        }
      }
      return { totalPln: round2(totalPln), count, otherCurrencies: [...other].sort() };
    },
  };
}
