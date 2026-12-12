/**
 * Push Routes
 * Web Push subscription management, preferences and test notification
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimiter } from '../middleware/rate-limiter.middleware';
import { pushNotificationService } from '../services/notifications/push-notification.instance';
import { isAllowedPushEndpoint } from '../services/notifications/push-endpoint';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

const router = Router();

const MAX_USER_AGENT_LENGTH = 512;

router.use(authenticate);

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048).refine(isAllowedPushEndpoint, 'endpoint must be an https URL of a known push service'),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  // Informational only: an over-long value is cut, never a reason to refuse the subscription.
  userAgent: z.string().optional(),
});

const unsubscribeSchema = z.object({ endpoint: z.string().min(1).max(2048) });

const preferencesSchema = z.object({
  enabled: z.boolean().optional(),
  leadDays: z.union([z.literal(1), z.literal(3), z.literal(7)]).optional(),
});

type Locale = 'pl' | 'en' | 'ru';

const TEST_NOTIFICATION: Record<Locale, { title: string; body: string }> = {
  pl: { title: 'Powiadomienia działają', body: 'Będziemy przypominać o zbliżających się terminach podatkowych.' },
  en: { title: 'Notifications are working', body: 'We will remind you about upcoming tax deadlines.' },
  ru: { title: 'Уведомления работают', body: 'Мы будем напоминать о приближающихся налоговых сроках.' },
};

function resolveLocale(locale: string | null | undefined): Locale {
  return locale === 'en' || locale === 'ru' || locale === 'pl' ? locale : 'pl';
}

async function getPreferences(userId: string, user: { pushRemindersEnabled: boolean; pushReminderLeadDays: number }) {
  const devices = await prisma.pushSubscription.count({ where: { userId } });
  return { enabled: user.pushRemindersEnabled, leadDays: user.pushReminderLeadDays, devices };
}

function validationError(res: Response, error: z.ZodError) {
  return res.status(400).json({ success: false, error: 'validation_error', details: error.errors });
}

router.get('/vapid-public-key', (_req: Request, res: Response) => {
  const publicKey = pushNotificationService.getPublicKey();
  if (!publicKey) {
    return res.status(503).json({ success: false, error: 'push_disabled' });
  }
  return res.json({ success: true, data: { publicKey } });
});

router.post('/subscriptions', async (req: Request, res: Response) => {
  const parsed = subscriptionSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error);
  try {
    const userAgent = (parsed.data.userAgent ?? req.get('user-agent'))?.slice(0, MAX_USER_AGENT_LENGTH);
    await pushNotificationService.subscribe(req.user!.userId, { ...parsed.data, userAgent });
    return res.status(201).json({ success: true, data: { subscribed: true } });
  } catch (error) {
    logger.error('Push subscribe failed', { error, userId: req.user?.userId });
    return res.status(500).json({ success: false, error: 'subscribe_failed' });
  }
});

router.delete('/subscriptions', async (req: Request, res: Response) => {
  const parsed = unsubscribeSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error);
  try {
    await pushNotificationService.unsubscribe(req.user!.userId, parsed.data.endpoint);
    return res.status(204).send();
  } catch (error) {
    logger.error('Push unsubscribe failed', { error, userId: req.user?.userId });
    return res.status(500).json({ success: false, error: 'unsubscribe_failed' });
  }
});

router.post('/test', rateLimiter({ windowMs: 60_000, max: 5 }), async (req: Request, res: Response) => {
  if (!pushNotificationService.isEnabled()) {
    return res.status(503).json({ success: false, error: 'push_disabled' });
  }
  try {
    const userId = req.user!.userId;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
    const { title, body } = TEST_NOTIFICATION[resolveLocale(user?.locale)];
    const { sent } = await pushNotificationService.sendToUser(userId, { title, body, url: '/', tag: 'push-test' });
    return res.json({ success: true, data: { sent } });
  } catch (error) {
    logger.error('Push test failed', { error, userId: req.user?.userId });
    return res.status(500).json({ success: false, error: 'test_failed' });
  }
});

router.get('/preferences', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { pushRemindersEnabled: true, pushReminderLeadDays: true },
    });
    if (!user) return res.status(404).json({ success: false, error: 'user_not_found' });
    return res.json({ success: true, data: await getPreferences(userId, user) });
  } catch (error) {
    logger.error('Push preferences read failed', { error, userId: req.user?.userId });
    return res.status(500).json({ success: false, error: 'preferences_failed' });
  }
});

router.patch('/preferences', async (req: Request, res: Response) => {
  const parsed = preferencesSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error);
  try {
    const userId = req.user!.userId;
    const data: { pushRemindersEnabled?: boolean; pushReminderLeadDays?: number } = {};
    if (parsed.data.enabled !== undefined) data.pushRemindersEnabled = parsed.data.enabled;
    if (parsed.data.leadDays !== undefined) data.pushReminderLeadDays = parsed.data.leadDays;
    const user = await prisma.user.update({
      where: { id: userId },
      data,
      select: { pushRemindersEnabled: true, pushReminderLeadDays: true },
    });
    return res.json({ success: true, data: await getPreferences(userId, user) });
  } catch (error) {
    logger.error('Push preferences update failed', { error, userId: req.user?.userId });
    return res.status(500).json({ success: false, error: 'preferences_failed' });
  }
});

export default router;
