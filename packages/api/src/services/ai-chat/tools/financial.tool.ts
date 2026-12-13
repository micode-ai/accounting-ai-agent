/**
 * Financial Summary Tool
 * LangChain tool for fetching financial data
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { FinancialData } from '../../../types/wfirma.types';
import { WFirmaIntegrationService } from '../../wfirma';
import { WFirmaCacheService } from '../../wfirma-cache.service';
import { formatFinancialData } from '../formatters';
import { SubscriptionService } from '../../subscription.service';
import { checkWFirmaLimit, incrementWFirmaUsage } from './usage-tracking';

export function createGetFinancialSummaryTool(
  wfirmaService: WFirmaIntegrationService,
  cacheService: WFirmaCacheService,
  userId: string,
  subscriptionService?: SubscriptionService
): StructuredToolInterface {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async ({ year }: { year: number }) => {
      try {
        const limitError = await checkWFirmaLimit(subscriptionService, userId, 'en');
        if (limitError) return limitError;

        // v2: document-based totals (net sales + expenses module); older cached
        // entries summed gross invoices with zero expenses/taxes and must not be served.
        const cacheKey = `financial_v2_${year}`;
        const cached = await cacheService.getCachedData<FinancialData>(
          userId,
          'financial',
          cacheKey
        );

        if (cached) {
          return formatFinancialData(cached);
        }

        const financialData = await wfirmaService.getFinancialData(year);
        await cacheService.cacheData(userId, 'financial', cacheKey, financialData);

        await incrementWFirmaUsage(subscriptionService, userId);

        return formatFinancialData(financialData);
      } catch (error) {
        logger.error('Failed to get financial summary', { error });
        return 'Error: Failed to fetch financial data from wFirma';
      }
    },
    {
      name: 'get_financial_summary',
      description:
        'Document totals for a year from wFirma: net sales (invoices, bills, receipts, corrections) and net booked expenses. NOT the accounting profit/loss. For "how much did I earn", "profit", "wynik", "ile zarobiłem", "сколько я заработал" call get_current_result first (uploaded wFirma interim RZiS); use this tool only when the user asks for sales/expense totals, or when get_current_result has no data, and then say it is sales minus booked expenses, not profit. Never report taxes or ZUS as unpaid from this tool.',
      schema: z.object({
        year: z.number().describe('Fiscal year (e.g., 2024)'),
      }),
    }
  );
}
