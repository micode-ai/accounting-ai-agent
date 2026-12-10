import crypto from 'crypto';
import { redis } from '../../lib/redis';
import { logger } from '../../utils/logger';
import { receiptOCRService } from './receipt-ocr.instance';
import { formatParsedReceipt } from './formatter';
import { ParsedReceipt } from './types';
import { getExpenseTranslations, getOcrTranslations, Locale } from '../../i18n';
import { credentialsService } from '../credentials.instance';
import { WFirmaServiceFactory } from '../wfirma-integration.factory';
import { CompanyEnrichmentService } from '../company-enrichment.service';
import { WFirmaCacheService } from '../wfirma-cache.service';
import { createExpenseFromParsedReceipt } from '../ai-chat/tools/expense.tools';
import { formatExpenseCreated } from '../ai-chat/formatters';

// How long parsed-receipt data lives in Redis. Long enough to read the card
// and decide; short enough that stale entries expire on their own.
const OCR_PARSED_TTL_SECONDS = 600;

export interface ReceiptExpenseServiceDeps {
  wfirmaFactory?: WFirmaServiceFactory;
  enrichmentService?: CompanyEnrichmentService;
  cacheService?: WFirmaCacheService;
}

export type RecognizeResult =
  | { ok: true; ocrId: string; parsed: ParsedReceipt; markdown: string }
  | { ok: false; reason: 'no_openai_key' | 'recognize_failed' };

/**
 * Channel-neutral receipt OCR -> wFirma expense logic shared by Telegram and web chat.
 */
export class ReceiptExpenseService {
  private readonly wfirmaFactory?: WFirmaServiceFactory;
  private readonly enrichmentService?: CompanyEnrichmentService;
  private readonly cacheService?: WFirmaCacheService;

  constructor({ wfirmaFactory, enrichmentService, cacheService }: ReceiptExpenseServiceDeps = {}) {
    this.wfirmaFactory = wfirmaFactory;
    this.enrichmentService = enrichmentService;
    this.cacheService = cacheService;
  }

  /**
   * OCR an image and cache the parsed receipt under `${cacheKeyPrefix}:${ocrId}`.
   * A missing OpenAI key or an OCR failure is returned as `{ ok: false }`; credential
   * lookup and Redis errors can still throw.
   */
  async recognize(opts: {
    userId: string;
    cacheKeyPrefix: string;
    image: Buffer;
    mimeType: string;
    locale: Locale;
  }): Promise<RecognizeResult> {
    const { userId, cacheKeyPrefix, image, mimeType, locale } = opts;

    // Vision is OpenAI-only.
    const userCreds = await credentialsService.getLLMCredentials(userId);
    if (!userCreds || userCreds.provider !== 'openai' || !userCreds.apiKey) {
      logger.warn('[ReceiptExpenseService] OCR skipped — no OpenAI credentials', {
        userId,
        provider: userCreds?.provider ?? null,
      });
      return { ok: false, reason: 'no_openai_key' };
    }

    let parsed: ParsedReceipt;
    let markdown: string;
    try {
      parsed = await receiptOCRService.extractFromImage(image, mimeType, locale, {
        apiKey: userCreds.apiKey,
      });
      markdown = formatParsedReceipt(parsed, locale);
    } catch (error) {
      logger.warn('[ReceiptExpenseService] OCR failed', {
        userId,
        error: (error as Error).message,
      });
      return { ok: false, reason: 'recognize_failed' };
    }

    const ocrId = crypto.randomBytes(6).toString('hex');
    await redis.setEx(`${cacheKeyPrefix}:${ocrId}`, OCR_PARSED_TTL_SECONDS, JSON.stringify(parsed));
    return { ok: true, ocrId, parsed, markdown };
  }

  /** Atomically take the cached receipt (GETDEL): a second caller gets null. */
  async claim(cacheKey: string): Promise<ParsedReceipt | null> {
    const raw = await redis.getDel(cacheKey);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ParsedReceipt;
    } catch (err) {
      logger.error('[ReceiptExpenseService] Failed to parse cached receipt', { err });
      return null;
    }
  }

  /** Put a claimed receipt back (after a failed create) so the user can retry. */
  async release(cacheKey: string, parsed: ParsedReceipt): Promise<void> {
    await redis.setEx(cacheKey, OCR_PARSED_TTL_SECONDS, JSON.stringify(parsed));
  }

  async createExpense(opts: {
    userId: string;
    parsed: ParsedReceipt;
    locale: Locale;
  }): Promise<{ markdown: string }> {
    const { userId, parsed, locale } = opts;
    if (!this.wfirmaFactory) {
      throw new Error('wFirma not configured');
    }

    try {
      const wfirmaService = await this.wfirmaFactory.getServiceForUser(userId);
      const expense = await createExpenseFromParsedReceipt(parsed, wfirmaService, {
        userId,
        locale,
        enrichmentService: this.enrichmentService,
        cacheService: this.cacheService,
      });
      const t = getOcrTranslations(locale);
      return { markdown: `${t.expenseCreated}\n\n${formatExpenseCreated(expense, locale)}` };
    } catch (error) {
      if (error instanceof Error && error.message === 'cannotResolveSeller') {
        throw new Error(getExpenseTranslations(locale).cannotResolveSeller);
      }
      throw error;
    }
  }

  async cancel(cacheKey: string): Promise<void> {
    await redis.del(cacheKey);
  }
}
