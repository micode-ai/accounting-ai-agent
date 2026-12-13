import { prisma } from '../../lib/prisma';
import { credentialsService } from '../credentials.instance';
import { financialStatementService } from '../financial-statements/financial-statement.instance';
import { wfirmaCacheService } from '../wfirma-cache.instance';
import { wfirmaServiceFactory } from '../wfirma-integration-factory.instance';
import { subscriptionService } from '../subscription.instance';
import { aiBudget } from '../ai-budget/ai-budget.instance';
import { checkWFirmaLimit, incrementWFirmaUsage } from '../ai-chat/tools/usage-tracking';
import { createYearResultSources } from './year-result.sources';
import { YearResultService } from './year-result.service';

export const yearResultService = new YearResultService(
  createYearResultSources({
    statements: financialStatementService,
    credentials: credentialsService,
    wfirmaFor: (userId) => wfirmaServiceFactory.getServiceForUser(userId),
    cache: wfirmaCacheService,
    prisma,
    // Company account only (never private accounts); null when AI Budget is not configured.
    companyAccount: async (userId) => (aiBudget ? aiBudget.accounts.getCompanyAccount(userId) : null),
    canCallWFirma: async (userId) => (await checkWFirmaLimit(subscriptionService, userId, 'en')) === null,
    onWFirmaCall: (userId) => incrementWFirmaUsage(subscriptionService, userId),
  }),
);
