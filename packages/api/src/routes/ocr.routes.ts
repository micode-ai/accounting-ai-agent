/**
 * OCR Routes
 * Receipt photo -> expense for the web chat. The card lives in the conversation as an
 * assistant message whose `metadata.receipt` tracks its state.
 */

import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimiter } from '../middleware/rate-limiter.middleware';
import { receiptExpenseService } from '../services/ocr/receipt-expense.instance';
import { ConversationRepository } from '../services/ai-chat/conversation-repository';
import { ChatMessage } from '../types/ai-chat.types';
import { getOcrTranslations, Locale } from '../i18n';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

const router = Router();
const conversationRepo = new ConversationRepository(prisma);

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

class InvalidFileError extends Error {}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new InvalidFileError('invalid_file'));
  },
});

const localeSchema = z.enum(['pl', 'en', 'ru']);

const uploadBodySchema = z.object({
  conversationId: z.string().uuid(),
  locale: localeSchema.optional(),
});

const cardActionSchema = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().min(1).max(128),
  locale: localeSchema.optional(),
});

function resolveLocale(locale: string | null | undefined): Locale {
  return locale === 'en' || locale === 'ru' || locale === 'pl' ? locale : 'pl';
}

async function userLocale(userId: string): Promise<Locale> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return resolveLocale(user?.locale);
}

function validationError(res: Response, error: z.ZodError) {
  return res.status(400).json({ success: false, error: 'validation_error', details: error.errors });
}

const ocrKey = (userId: string, ocrId: string) => `web:ocr:${userId}:${ocrId}`;

/** Runs multer and maps its failures to localized JSON responses (not the global handler). */
async function handleUpload(req: Request, res: Response, next: NextFunction) {
  upload.single('image')(req, res, async (err: unknown) => {
    if (!err) return next();
    let status: number;
    let code: 'invalid_file' | 'file_too_large';
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      status = 413;
      code = 'file_too_large';
    } else if (err instanceof InvalidFileError || err instanceof multer.MulterError) {
      status = 400;
      code = 'invalid_file';
    } else {
      return next(err);
    }
    try {
      const t = getOcrTranslations(await userLocale(req.user!.userId));
      return res.status(status).json({
        success: false,
        error: code,
        message: code === 'file_too_large' ? t.fileTooLarge : t.invalidFile,
      });
    } catch (e) {
      return next(e);
    }
  });
}

router.use(authenticate);
router.use(rateLimiter({ windowMs: 60_000, max: 10 }));

router.post('/receipt', handleUpload, async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    if (!req.file) {
      const t = getOcrTranslations(await userLocale(userId));
      return res.status(400).json({ success: false, error: 'invalid_file', message: t.invalidFile });
    }
    const parsedBody = uploadBodySchema.safeParse(req.body);
    if (!parsedBody.success) return validationError(res, parsedBody.error);
    const { conversationId } = parsedBody.data;

    const conversation = await conversationRepo.findAuthorized(conversationId, userId);
    if (!conversation) {
      return res.status(404).json({ success: false, error: 'conversation_not_found' });
    }

    const locale = parsedBody.data.locale ?? (await userLocale(userId));
    const t = getOcrTranslations(locale);

    const result = await receiptExpenseService.recognize({
      userId,
      cacheKeyPrefix: `web:ocr:${userId}`,
      image: req.file.buffer,
      mimeType: req.file.mimetype,
      locale,
    });
    if (!result.ok) {
      return res.status(422).json({
        success: false,
        error: result.reason,
        message: result.reason === 'no_openai_key' ? t.noApiKey : t.recognizeFailed,
      });
    }

    const authorName = await conversationRepo.getUserDisplayName(userId);
    const now = Date.now();
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: `📷 ${t.receiptPhoto}`,
      timestamp: new Date(now),
      authorId: userId,
      authorName,
      metadata: { receiptUpload: true },
    };
    const assistantMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: result.markdown,
      timestamp: new Date(now + 1),
      metadata: { receipt: { ocrId: result.ocrId, ownerId: userId, status: 'pending' } },
    };
    try {
      await conversationRepo.appendMessages(conversationId, [userMessage, assistantMessage]);
    } catch (error) {
      // No card will ever reference this receipt: drop the cached data.
      await receiptExpenseService.cancel(ocrKey(userId, result.ocrId)).catch(() => undefined);
      throw error;
    }

    return res.json({
      success: true,
      data: { ocrId: result.ocrId, messageId: assistantMessage.id, markdown: result.markdown },
    });
  } catch (error) {
    logger.error('Receipt upload failed', { error, userId });
    return res.status(500).json({ success: false, error: 'receipt_failed' });
  }
});

/**
 * Verifies the caller may act on this card: conversation access plus the card's
 * receipt metadata (owner + ocrId). Responds 404 and returns null otherwise.
 */
async function authorizeCard(
  req: Request,
  res: Response,
  data: { conversationId: string; messageId: string }
): Promise<{ conversationId: string; messageId: string } | null> {
  const userId = req.user!.userId;
  const conversation = await conversationRepo.findAuthorized(data.conversationId, userId);
  const messages = ((conversation?.messages as unknown as ChatMessage[]) ?? []) as ChatMessage[];
  const receipt = messages.find((m) => m.id === data.messageId)?.metadata?.receipt;
  if (!conversation || !receipt || receipt.ownerId !== userId || receipt.ocrId !== req.params.ocrId) {
    res.status(404).json({ success: false, error: 'not_found' });
    return null;
  }
  if (receipt.status !== 'pending') {
    res.status(409).json({ success: false, error: 'not_pending', status: receipt.status });
    return null;
  }
  return data;
}

router.post('/receipt/:ocrId/expense', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { ocrId } = req.params;
  const parsedBody = cardActionSchema.safeParse(req.body);
  if (!parsedBody.success) return validationError(res, parsedBody.error);
  const { conversationId, messageId } = parsedBody.data;

  try {
    if (!(await authorizeCard(req, res, parsedBody.data))) return;

    const locale = parsedBody.data.locale ?? (await userLocale(userId));
    const t = getOcrTranslations(locale);
    const cacheKey = ocrKey(userId, ocrId);

    const parsed = await receiptExpenseService.claim(cacheKey);
    if (!parsed) {
      await conversationRepo
        .transitionReceiptStatus(conversationId, messageId, 'pending', 'expired')
        .catch((error) => logger.error('Failed to mark receipt card expired', { error, conversationId, messageId }));
      return res.status(404).json({ success: false, error: 'expired', message: t.expenseExpired });
    }

    let created: { markdown: string };
    try {
      created = await receiptExpenseService.createExpense({ userId, parsed, locale });
    } catch (error) {
      logger.error('Receipt expense creation failed', { error, userId, ocrId });
      try {
        // Restore the key only while the card is still pending (locked check); a card the
        // user cancelled mid-flight must not become claimable again.
        if (await conversationRepo.transitionReceiptStatus(conversationId, messageId, 'pending', 'pending')) {
          await receiptExpenseService.release(cacheKey, parsed);
        }
      } catch (releaseError) {
        logger.error('Failed to release receipt after failed expense creation', { error: releaseError, userId, ocrId });
      }
      const detail = error instanceof Error ? error.message : String(error);
      return res.status(502).json({
        success: false,
        error: 'expense_failed',
        message: t.expenseCreateFailed.replace('{error}', detail),
      });
    }

    // The expense exists now; never release. Card bookkeeping failures must not fail the request.
    try {
      // No-op if the card was cancelled meanwhile; the expense exists either way.
      await conversationRepo.transitionReceiptStatus(conversationId, messageId, 'pending', 'added');
      await conversationRepo.appendMessages(conversationId, [
        { id: crypto.randomUUID(), role: 'assistant', content: created.markdown, timestamp: new Date() },
      ]);
    } catch (error) {
      logger.error('Failed to record created expense in conversation', { error, conversationId, messageId });
    }

    return res.json({ success: true, data: { markdown: created.markdown } });
  } catch (error) {
    logger.error('Receipt expense failed', { error, userId, ocrId });
    return res.status(500).json({ success: false, error: 'expense_failed' });
  }
});

router.post('/receipt/:ocrId/cancel', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { ocrId } = req.params;
  const parsedBody = cardActionSchema.safeParse(req.body);
  if (!parsedBody.success) return validationError(res, parsedBody.error);
  const { conversationId, messageId } = parsedBody.data;

  try {
    if (!(await authorizeCard(req, res, parsedBody.data))) return;

    await receiptExpenseService.cancel(ocrKey(userId, ocrId));
    const cancelled = await conversationRepo.transitionReceiptStatus(conversationId, messageId, 'pending', 'cancelled');
    if (cancelled) {
      // Leave the outcome in the history so the AI and other members see it. Best effort.
      try {
        const t = getOcrTranslations(parsedBody.data.locale ?? (await userLocale(userId)));
        await conversationRepo.appendMessages(conversationId, [
          { id: crypto.randomUUID(), role: 'assistant', content: t.expenseCancelled, timestamp: new Date() },
        ]);
      } catch (error) {
        logger.error('Failed to record receipt cancel in conversation', { error, conversationId, messageId });
      }
    }
    return res.status(204).send();
  } catch (error) {
    logger.error('Receipt cancel failed', { error, userId, ocrId });
    return res.status(500).json({ success: false, error: 'cancel_failed' });
  }
});

export default router;
