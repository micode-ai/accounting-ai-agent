/**
 * Financial statement routes
 * Upload (e-Sprawozdanie XML), list, get and delete stored financial statements.
 */

import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimiter } from '../middleware/rate-limiter.middleware';
import { financialStatementService } from '../services/financial-statements/financial-statement.instance';
import { StatementAccessError } from '../services/financial-statements/financial-statement.service';
import { StatementParseError } from '../services/financial-statements/statement.types';
import { getFinancialStatementTranslations, Locale } from '../i18n';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

const router = Router();

const MAX_XML_BYTES = 5 * 1024 * 1024;
const ACCEPTED_MIMETYPES = ['text/xml', 'application/xml', 'application/octet-stream'];

class InvalidFileError extends Error {}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_XML_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const isXml = file.originalname.toLowerCase().endsWith('.xml') && ACCEPTED_MIMETYPES.includes(file.mimetype.split(';')[0].trim().toLowerCase());
    if (isXml) cb(null, true);
    else cb(new InvalidFileError('invalid_file'));
  },
});

const MAX_FILE_NAME_LENGTH = 255;

const idParamsSchema = z.object({ id: z.string().uuid() });

type ErrorCode =
  | 'invalid_file'
  | 'file_too_large'
  | 'invalid_xml'
  | 'unsupported_format'
  | 'missing_period'
  | 'not_allowed'
  | 'not_found';

const STATUS: Record<ErrorCode, number> = {
  invalid_file: 400,
  file_too_large: 413,
  invalid_xml: 422,
  unsupported_format: 422,
  missing_period: 422,
  not_allowed: 403,
  not_found: 404,
};

type MessageKey =
  | 'invalidFile'
  | 'fileTooLarge'
  | 'invalidXml'
  | 'unsupportedFormat'
  | 'unsupportedVariant'
  | 'missingPeriod'
  | 'notAllowed'
  | 'notFound';

const MESSAGE_KEY: Record<ErrorCode, MessageKey> = {
  invalid_file: 'invalidFile',
  file_too_large: 'fileTooLarge',
  invalid_xml: 'invalidXml',
  unsupported_format: 'unsupportedFormat',
  missing_period: 'missingPeriod',
  not_allowed: 'notAllowed',
  not_found: 'notFound',
};

function resolveLocale(locale: string | null | undefined): Locale {
  return locale === 'en' || locale === 'ru' || locale === 'pl' ? locale : 'pl';
}

/** A valid body `locale` (pl|en|ru) wins over the stored user locale. */
async function messageLocale(req: Request, userId: string): Promise<Locale> {
  const requested = (req.body as { locale?: unknown } | undefined)?.locale;
  if (requested === 'pl' || requested === 'en' || requested === 'ru') return requested;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return resolveLocale(user?.locale);
}

async function sendError(req: Request, res: Response, userId: string, code: ErrorCode, messageKey?: MessageKey) {
  const t = getFinancialStatementTranslations(await messageLocale(req, userId));
  return res
    .status(STATUS[code])
    .json({ success: false, error: code, message: t[messageKey ?? MESSAGE_KEY[code]] });
}

/** Runs multer and maps its failures to localized JSON responses (not the global handler). */
function handleUpload(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, async (err: unknown) => {
    if (!err) return next();
    let code: ErrorCode;
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') code = 'file_too_large';
    else if (err instanceof InvalidFileError || err instanceof multer.MulterError) code = 'invalid_file';
    else return next(err);
    try {
      return await sendError(req, res, req.user!.userId, code);
    } catch (e) {
      return next(e);
    }
  });
}

/** Maps service errors to localized responses; returns false for anything unexpected. */
async function respondKnownError(req: Request, res: Response, userId: string, error: unknown): Promise<boolean> {
  if (error instanceof StatementParseError || error instanceof StatementAccessError) {
    const unsupportedVariant = error instanceof StatementParseError && error.variant !== undefined;
    await sendError(req, res, userId, error.code, unsupportedVariant ? 'unsupportedVariant' : undefined);
    return true;
  }
  return false;
}

router.use(authenticate);
router.use(rateLimiter({ windowMs: 60_000, max: 10 }));

router.post('/upload', handleUpload, async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    if (!req.file) return await sendError(req, res, userId, 'invalid_file');
    const xml = req.file.buffer.toString('utf8');
    const data = await financialStatementService.upload(userId, xml, req.file.originalname?.slice(0, MAX_FILE_NAME_LENGTH) || null);
    return res.json({ success: true, data });
  } catch (error) {
    if (await respondKnownError(req, res, userId, error)) return;
    logger.error('Financial statement upload failed', { error, userId });
    return res.status(500).json({ success: false, error: 'upload_failed' });
  }
});

router.get('/', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    const data = await financialStatementService.list(userId);
    return res.json({ success: true, data });
  } catch (error) {
    logger.error('Financial statement list failed', { error, userId });
    return res.status(500).json({ success: false, error: 'list_failed' });
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const params = idParamsSchema.safeParse(req.params);
  if (!params.success) {
    return res.status(400).json({ success: false, error: 'validation_error', details: params.error.errors });
  }
  try {
    const data = await financialStatementService.getById(userId, params.data.id);
    return res.json({ success: true, data });
  } catch (error) {
    if (await respondKnownError(req, res, userId, error)) return;
    logger.error('Financial statement get failed', { error, userId });
    return res.status(500).json({ success: false, error: 'get_failed' });
  }
});

router.delete('/:id', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const params = idParamsSchema.safeParse(req.params);
  if (!params.success) {
    return res.status(400).json({ success: false, error: 'validation_error', details: params.error.errors });
  }
  try {
    await financialStatementService.delete(userId, params.data.id);
    return res.status(204).send();
  } catch (error) {
    if (await respondKnownError(req, res, userId, error)) return;
    logger.error('Financial statement delete failed', { error, userId });
    return res.status(500).json({ success: false, error: 'delete_failed' });
  }
});

export default router;
