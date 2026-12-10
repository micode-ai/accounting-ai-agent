import { ReceiptExpenseService } from './receipt-expense.service';
import { wfirmaServiceFactory } from '../wfirma-integration-factory.instance';
import { companyEnrichmentService } from '../company-enrichment.instance';
import { wfirmaCacheService } from '../wfirma-cache.instance';

export const receiptExpenseService = new ReceiptExpenseService({
  wfirmaFactory: wfirmaServiceFactory,
  enrichmentService: companyEnrichmentService,
  cacheService: wfirmaCacheService,
});
