import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { wfirmaServiceFactory } from '../wfirma-integration-factory.instance';
import { FinancialStatementService } from './financial-statement.service';

async function getCompanyNip(userId: string): Promise<string | null> {
  try {
    if (!(await wfirmaServiceFactory.hasUserCredentials(userId))) return null;
    const wfirma = await wfirmaServiceFactory.getServiceForUser(userId);
    return (await wfirma.getCompanyData())?.nip || null;
  } catch (error) {
    logger.warn('Financial statements: wFirma company NIP unavailable', { userId, error: (error as Error).message });
    return null;
  }
}

export const financialStatementService = new FinancialStatementService({ prisma, getCompanyNip });
