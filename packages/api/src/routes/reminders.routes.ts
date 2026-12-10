/**
 * Reminders Routes
 * Tax reminder list, item statuses, rule opt-outs, hints and custom reminders
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { remindersService } from '../services/reminders/reminders.instance';
import { ReminderNotFoundError, ReminderValidationError } from '../services/reminders/reminders.types';
import { RULE_GROUPS } from '../services/tax-calendar.service';
import { logger } from '../utils/logger';

const router = Router();
router.use(authenticate);

const MAX_SPAN_DAYS = 120;
const DAY_MS = 86_400_000;

function parseLocalDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

const dateString = z.string().refine((v) => parseLocalDate(v) !== null, 'date must be YYYY-MM-DD');
const keyParam = z.string().min(1).max(200);

const listQuerySchema = z.object({
  locale: z.enum(['pl', 'en', 'ru']).default('pl'),
  from: dateString.optional(),
  to: dateString.optional(),
});

const statusSchema = z.object({ status: z.enum(['done', 'open']) });
const suggestionSchema = z.object({ action: z.enum(['confirm', 'reject']) });
const optOutSchema = z.object({ optedOut: z.boolean() });
const ruleGroupParam = z.string().refine((v) => RULE_GROUPS.includes(v), 'unknown rule group');
const hintParam = z.enum(['not-vat-payer']);
const idParam = z.string().uuid();

const customFields = {
  title: z.string().trim().min(1).max(120),
  note: z.string().max(500).optional(),
  date: dateString,
  repeat: z.enum(['none', 'monthly']).optional(),
};
const createCustomSchema = z.object(customFields);
const updateCustomSchema = z
  .object({
    title: customFields.title.optional(),
    note: customFields.note,
    date: customFields.date.optional(),
    repeat: customFields.repeat,
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field is required');

function validationError(res: Response, error: z.ZodError) {
  return res.status(400).json({ success: false, error: 'validation_error', details: error.errors });
}

function handleError(res: Response, req: Request, error: unknown, label: string) {
  if (error instanceof ReminderNotFoundError) {
    return res.status(404).json({ success: false, error: 'not_found', message: error.message });
  }
  if (error instanceof ReminderValidationError) {
    return res.status(400).json({ success: false, error: 'validation_error', message: error.message });
  }
  // Name + message only: never the request body or expense fields
  const err = error instanceof Error ? error : new Error(String(error));
  // Prisma validation messages embed the query arguments (user data): log the name only.
  const message = err.name === 'PrismaClientValidationError' ? '[redacted]' : err.message.slice(0, 300);
  logger.error(label, { userId: req.user?.userId, errorName: err.name, error: message });
  return res.status(500).json({ success: false, error: 'internal_error', message: 'Internal server error' });
}

router.get('/', async (req: Request, res: Response) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) return validationError(res, parsed.error);
  const { locale, from, to } = parsed.data;
  const fromDate = from ? parseLocalDate(from)! : undefined;
  const toDate = to ? parseLocalDate(to)! : undefined;
  if (fromDate && toDate) {
    const span = Math.round((toDate.getTime() - fromDate.getTime()) / DAY_MS);
    if (span < 0) return res.status(400).json({ success: false, error: 'validation_error', message: '`to` must not be before `from`' });
    if (span > MAX_SPAN_DAYS) {
      return res.status(400).json({ success: false, error: 'validation_error', message: `Range must not exceed ${MAX_SPAN_DAYS} days` });
    }
  }
  try {
    const opts: { locale: 'pl' | 'en' | 'ru'; from?: Date; to?: Date } = { locale };
    if (fromDate) opts.from = fromDate;
    if (toDate) opts.to = toDate;
    const data = await remindersService.list(req.user!.userId, opts);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, req, error, 'Reminders list failed');
  }
});

router.put('/items/:key/status', async (req: Request, res: Response) => {
  const key = keyParam.safeParse(req.params.key);
  const body = statusSchema.safeParse(req.body);
  if (!key.success) return validationError(res, key.error);
  if (!body.success) return validationError(res, body.error);
  try {
    await remindersService.setStatus(req.user!.userId, key.data, body.data.status);
    return res.json({ success: true });
  } catch (error) {
    return handleError(res, req, error, 'Reminder status update failed');
  }
});

router.post('/items/:key/suggestion', async (req: Request, res: Response) => {
  const key = keyParam.safeParse(req.params.key);
  const body = suggestionSchema.safeParse(req.body);
  if (!key.success) return validationError(res, key.error);
  if (!body.success) return validationError(res, body.error);
  try {
    if (body.data.action === 'confirm') await remindersService.confirmSuggestion(req.user!.userId, key.data);
    else await remindersService.rejectSuggestion(req.user!.userId, key.data);
    return res.json({ success: true });
  } catch (error) {
    return handleError(res, req, error, 'Reminder suggestion action failed');
  }
});

router.put('/rules/:ruleGroup/opt-out', async (req: Request, res: Response) => {
  const group = ruleGroupParam.safeParse(req.params.ruleGroup);
  const body = optOutSchema.safeParse(req.body);
  if (!group.success) return validationError(res, group.error);
  if (!body.success) return validationError(res, body.error);
  try {
    await remindersService.setOptOut(req.user!.userId, group.data, body.data.optedOut);
    return res.json({ success: true });
  } catch (error) {
    return handleError(res, req, error, 'Reminder opt-out failed');
  }
});

router.post('/hints/:hintKey/dismiss', async (req: Request, res: Response) => {
  const hint = hintParam.safeParse(req.params.hintKey);
  if (!hint.success) return validationError(res, hint.error);
  try {
    await remindersService.dismissHint(req.user!.userId, hint.data);
    return res.json({ success: true });
  } catch (error) {
    return handleError(res, req, error, 'Reminder hint dismiss failed');
  }
});

router.post('/custom', async (req: Request, res: Response) => {
  const body = createCustomSchema.safeParse(req.body);
  if (!body.success) return validationError(res, body.error);
  try {
    const data = await remindersService.createCustom(req.user!.userId, body.data);
    return res.status(201).json({ success: true, data });
  } catch (error) {
    return handleError(res, req, error, 'Custom reminder create failed');
  }
});

router.patch('/custom/:id', async (req: Request, res: Response) => {
  const id = idParam.safeParse(req.params.id);
  const body = updateCustomSchema.safeParse(req.body);
  if (!id.success) return validationError(res, id.error);
  if (!body.success) return validationError(res, body.error);
  try {
    const data = await remindersService.updateCustom(req.user!.userId, id.data, body.data);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, req, error, 'Custom reminder update failed');
  }
});

router.delete('/custom/:id', async (req: Request, res: Response) => {
  const id = idParam.safeParse(req.params.id);
  if (!id.success) return validationError(res, id.error);
  try {
    await remindersService.deleteCustom(req.user!.userId, id.data);
    return res.json({ success: true });
  } catch (error) {
    return handleError(res, req, error, 'Custom reminder delete failed');
  }
});

export default router;
