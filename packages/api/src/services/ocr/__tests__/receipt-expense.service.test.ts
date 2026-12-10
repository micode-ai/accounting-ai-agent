import { ReceiptExpenseService } from '../receipt-expense.service';

jest.mock('../../../lib/redis', () => ({
  redis: {
    setEx: jest.fn().mockResolvedValue('OK'),
    getDel: jest.fn(),
    del: jest.fn().mockResolvedValue(1),
  },
}));
jest.mock('../../credentials.instance', () => ({
  credentialsService: { getLLMCredentials: jest.fn() },
}));
jest.mock('../receipt-ocr.instance', () => ({
  receiptOCRService: { extractFromImage: jest.fn() },
}));
jest.mock('../formatter', () => ({
  formatParsedReceipt: jest.fn().mockReturnValue('**Receipt card**'),
}));
jest.mock('../../ai-chat/tools/expense.tools', () => ({
  createExpenseFromParsedReceipt: jest.fn(),
}));
jest.mock('../../ai-chat/formatters', () => ({
  formatExpenseCreated: jest.fn().mockReturnValue('**Expense card**'),
}));
jest.mock('../../../i18n', () => ({
  getOcrTranslations: () => ({ expenseCreated: 'Expense created!' }),
  getExpenseTranslations: () => ({ cannotResolveSeller: 'Cannot resolve seller.' }),
}));

import { redis } from '../../../lib/redis';
import { credentialsService } from '../../credentials.instance';
import { receiptOCRService } from '../receipt-ocr.instance';
import { createExpenseFromParsedReceipt } from '../../ai-chat/tools/expense.tools';

const PARSED = { sellerName: 'BIEDRONKA', totalGross: 47.5, currency: 'PLN', documentType: 'paragon' } as any;

describe('ReceiptExpenseService', () => {
  beforeEach(() => jest.clearAllMocks());

  const recognizeOpts = {
    userId: 'u1',
    cacheKeyPrefix: 'web:ocr:u1',
    image: Buffer.from('x'),
    mimeType: 'image/jpeg',
    locale: 'pl' as const,
  };

  it('recognize returns no_openai_key when provider is not openai', async () => {
    (credentialsService.getLLMCredentials as jest.Mock).mockResolvedValue({ provider: 'anthropic', apiKey: 'k' });
    const res = await new ReceiptExpenseService().recognize(recognizeOpts);
    expect(res).toEqual({ ok: false, reason: 'no_openai_key' });
    expect(receiptOCRService.extractFromImage).not.toHaveBeenCalled();
  });

  it('recognize returns recognize_failed when OCR throws', async () => {
    (credentialsService.getLLMCredentials as jest.Mock).mockResolvedValue({ provider: 'openai', apiKey: 'k' });
    (receiptOCRService.extractFromImage as jest.Mock).mockRejectedValue(new Error('boom'));
    const res = await new ReceiptExpenseService().recognize(recognizeOpts);
    expect(res).toEqual({ ok: false, reason: 'recognize_failed' });
  });

  it('recognize caches parsed receipt under prefix:ocrId with TTL 600', async () => {
    (credentialsService.getLLMCredentials as jest.Mock).mockResolvedValue({ provider: 'openai', apiKey: 'k' });
    (receiptOCRService.extractFromImage as jest.Mock).mockResolvedValue(PARSED);
    const res = await new ReceiptExpenseService().recognize(recognizeOpts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.markdown).toBe('**Receipt card**');
    expect(redis.setEx).toHaveBeenCalledWith(`web:ocr:u1:${res.ocrId}`, 600, JSON.stringify(PARSED));
  });

  it('claim returns parsed once and null on second call', async () => {
    (redis.getDel as jest.Mock).mockResolvedValueOnce(JSON.stringify(PARSED)).mockResolvedValueOnce(null);
    const svc = new ReceiptExpenseService();
    expect(await svc.claim('k')).toEqual(PARSED);
    expect(await svc.claim('k')).toBeNull();
  });

  it('claim returns null on invalid JSON', async () => {
    (redis.getDel as jest.Mock).mockResolvedValueOnce('{not json');
    expect(await new ReceiptExpenseService().claim('k')).toBeNull();
  });

  it('release re-stores the receipt', async () => {
    await new ReceiptExpenseService().release('k', PARSED);
    expect(redis.setEx).toHaveBeenCalledWith('k', 600, JSON.stringify(PARSED));
  });

  it('createExpense returns markdown on success', async () => {
    (createExpenseFromParsedReceipt as jest.Mock).mockResolvedValue({ id: 1 });
    const svc = new ReceiptExpenseService({
      wfirmaFactory: { getServiceForUser: jest.fn().mockResolvedValue({}) } as any,
    });
    const res = await svc.createExpense({ userId: 'u1', parsed: PARSED, locale: 'pl' });
    expect(res.markdown).toBe('Expense created!\n\n**Expense card**');
  });

  it('createExpense throws localized cannotResolveSeller message', async () => {
    (createExpenseFromParsedReceipt as jest.Mock).mockRejectedValue(new Error('cannotResolveSeller'));
    const svc = new ReceiptExpenseService({
      wfirmaFactory: { getServiceForUser: jest.fn().mockResolvedValue({}) } as any,
    });
    await expect(svc.createExpense({ userId: 'u1', parsed: PARSED, locale: 'pl' })).rejects.toThrow(
      'Cannot resolve seller.',
    );
  });

  it('cancel deletes the cache key', async () => {
    await new ReceiptExpenseService().cancel('k');
    expect(redis.del).toHaveBeenCalledWith('k');
  });
});
