import { prisma } from '../../lib/prisma';
import { credentialsService } from '../credentials.instance';
import { financialStatementService } from '../financial-statements/financial-statement.instance';
import { wfirmaServiceFactory } from '../wfirma-integration-factory.instance';
import { wfirmaCacheService } from '../wfirma-cache.instance';
import { subscriptionService } from '../subscription.instance';
import { checkWFirmaLimit, incrementWFirmaUsage } from '../ai-chat/tools/usage-tracking';
import { createSalaryCostsSources } from './salary-costs.sources';
import { resolveHrAccess } from '../hr/hr-access';
import { SalaryCostsService } from './salary-costs.service';

export const salaryCostsService = new SalaryCostsService(
  createSalaryCostsSources({
    statements: financialStatementService,
    credentials: credentialsService,
    wfirmaFor: (userId) => wfirmaServiceFactory.getServiceForUser(userId),
    prisma,
    hrAccessFor: (userId) => resolveHrAccess(prisma, userId),
    canCallWFirma: async (userId) => (await checkWFirmaLimit(subscriptionService, userId, 'en')) === null,
    onWFirmaCall: (userId) => incrementWFirmaUsage(subscriptionService, userId),
    cache: wfirmaCacheService,
  }),
);
