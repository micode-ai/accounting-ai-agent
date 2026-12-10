import { Markup } from 'telegraf';
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { getOcrTranslations, Locale } from '../../i18n';
import { WFirmaServiceFactory } from '../wfirma-integration.factory';
import { CompanyEnrichmentService } from '../company-enrichment.service';
import { WFirmaCacheService } from '../wfirma-cache.service';
import { ReceiptExpenseService } from '../ocr/receipt-expense.service';
import { convertToTelegramMarkdown, splitMessage } from './markdown-converter';

interface OcrFlowHandlerDeps {
  wfirmaFactory?: WFirmaServiceFactory;
  enrichmentService?: CompanyEnrichmentService;
  cacheService?: WFirmaCacheService;
  receiptExpenseService?: ReceiptExpenseService;
}

type LinkedAccount = { id: string; userId: string; activeConversationId: string | null };

function resolveLocale(languageCode: string | undefined): Locale {
  const lang = languageCode ?? 'pl';
  if (lang.startsWith('ru')) return 'ru';
  if (lang.startsWith('en')) return 'en';
  return 'pl';
}

export class OcrFlowHandler {
  private readonly wfirmaFactory?: WFirmaServiceFactory;

  private readonly receiptExpenseService: ReceiptExpenseService;

  constructor({ wfirmaFactory, enrichmentService, cacheService, receiptExpenseService }: OcrFlowHandlerDeps) {
    this.wfirmaFactory = wfirmaFactory;
    this.receiptExpenseService =
      receiptExpenseService ?? new ReceiptExpenseService({ wfirmaFactory, enrichmentService, cacheService });
  }

  /**
   * Process a photo message: download, OCR, cache result, reply with a card
   * and "Add as expense" / "Cancel" inline buttons.
   *
   * Caller must have already verified that `link` is valid and rate-limit
   * passed before invoking this method.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async handlePhoto(ctx: any, link: LinkedAccount): Promise<void> {
    const telegramUserId = String(ctx.from?.id);
    const locale = resolveLocale(ctx.from?.language_code);
    const t = getOcrTranslations(locale);

    await ctx.sendChatAction('typing');
    const ackMsg = await ctx.reply(`🔍 ${t.recognizing}`);

    type PhotoSize = { file_id: string; width: number; height: number };
    const photos = ctx.message.photo as PhotoSize[];
    const largest = photos.reduce((a, b) => (a.width * a.height >= b.width * b.height ? a : b));
    const fileLink = await ctx.telegram.getFileLink(largest.file_id);

    const response = await fetch(fileLink.toString());
    if (!response.ok) {
      throw new Error(`Failed to download photo: ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());

    const result = await this.receiptExpenseService.recognize({
      userId: link.userId,
      cacheKeyPrefix: `telegram:ocr:${telegramUserId}`,
      image: buffer,
      mimeType: 'image/jpeg',
      locale,
    });

    try {
      await ctx.telegram.deleteMessage(ackMsg.chat.id, ackMsg.message_id);
    } catch { /* best effort */ }

    if (!result.ok) {
      await ctx.reply(`⚠️ ${result.reason === 'no_openai_key' ? t.noApiKey : t.recognizeFailed}`);
      return;
    }
    const { ocrId, markdown } = result;

    const keyboard = Markup.inlineKeyboard([
      [Markup.button.callback(t.addAsExpense, `ocr:add:${ocrId}`)],
      [Markup.button.callback(t.cancel, `ocr:cancel:${ocrId}`)],
    ]);

    const telegramText = convertToTelegramMarkdown(markdown);
    const chunks = splitMessage(telegramText);
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const opts = isLast
        ? { parse_mode: 'MarkdownV2' as const, reply_markup: keyboard.reply_markup }
        : { parse_mode: 'MarkdownV2' as const };
      try {
        await ctx.reply(chunks[i], opts);
      } catch {
        // eslint-disable-next-line no-useless-escape
        const plainText = chunks[i].replace(/\\([_*\[\]()~`>#\+\-=|{}.!\\])/g, '$1');
        await ctx.reply(plainText, isLast ? { reply_markup: keyboard.reply_markup } : undefined);
      }
    }
  }

  /**
   * Callback for the "✅ Add as expense" inline button. Retrieves the cached
   * parsed receipt and pushes it to wFirma as an expense.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async handleAdd(ctx: any, ocrId: string): Promise<void> {
    const telegramUserId = String(ctx.from?.id);
    const locale = resolveLocale(ctx.from?.language_code);
    const t = getOcrTranslations(locale);

    const link = await prisma.telegramLink.findUnique({ where: { telegramUserId } });
    if (!link) {
      await ctx.answerCbQuery('Account not linked.');
      return;
    }

    const cacheKey = `telegram:ocr:${telegramUserId}:${ocrId}`;
    // Atomic claim: a double-click gets null on the second callback.
    const parsed = await this.receiptExpenseService.claim(cacheKey);
    if (!parsed) {
      await ctx.answerCbQuery();
      await ctx.reply(`⚠️ ${t.expenseExpired}`);
      return;
    }

    if (!this.wfirmaFactory) {
      logger.error('[OcrFlowHandler] wfirmaFactory not configured — cannot create expense from OCR');
      await this.receiptExpenseService.release(cacheKey, parsed);
      await ctx.answerCbQuery();
      await ctx.reply(`⚠️ ${t.expenseCreateFailed.replace('{error}', 'wFirma not configured')}`);
      return;
    }

    await ctx.answerCbQuery(t.expenseCreating);
    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    } catch { /* best effort — disable buttons to prevent double-click */ }

    let successText: string;
    try {
      ({ markdown: successText } = await this.receiptExpenseService.createExpense({
        userId: link.userId,
        parsed,
        locale,
      }));
    } catch (error) {
      // Re-store so the user can retry. Only a failed create may release;
      // once the expense exists the receipt must stay consumed.
      try {
        await this.receiptExpenseService.release(cacheKey, parsed);
      } catch (releaseErr) {
        logger.error('[OcrFlowHandler] Failed to release receipt after create failure', { releaseErr });
      }
      const msg = error instanceof Error ? error.message : 'unknown';
      logger.error('[OcrFlowHandler] Failed to create expense from OCR', {
        userId: link.userId,
        telegramUserId,
        error: msg,
      });
      await ctx.reply(`${t.expenseCreateFailed.replace('{error}', msg)}`);
      return;
    }

    const tgText = convertToTelegramMarkdown(successText);
    const chunks = splitMessage(tgText);
    for (const chunk of chunks) {
      try {
        await ctx.reply(chunk, { parse_mode: 'MarkdownV2' });
      } catch {
        // eslint-disable-next-line no-useless-escape
        const plainText = chunk.replace(/\\([_*\[\]()~`>#\+\-=|{}.!\\])/g, '$1');
        await ctx.reply(plainText);
      }
    }
  }

  /**
   * Callback for the "❌ Cancel" inline button. Drops the cached receipt.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async handleCancel(ctx: any, ocrId: string): Promise<void> {
    const telegramUserId = String(ctx.from?.id);
    const locale = resolveLocale(ctx.from?.language_code);
    const t = getOcrTranslations(locale);

    await this.receiptExpenseService.cancel(`telegram:ocr:${telegramUserId}:${ocrId}`);
    await ctx.answerCbQuery();
    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    } catch { /* best effort */ }
    await ctx.reply(t.expenseCancelled);
  }
}
