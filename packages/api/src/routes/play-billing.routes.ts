/**
 * Google Play alternative billing (EEA) — Stripe checkout for the Play app.
 * Mounted at /api/billing/play-alt. See docs/GOOGLE_PLAY_ALT_BILLING.md.
 *
 * GET  /status   public  → { enabled }
 * POST /intent   JWT     { priceId } → { nonce, expiresAt }
 * POST /checkout nonce   { nonce, externalTransactionToken } → { checkoutUrl }  (called by the native app)
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimiter } from '../middleware/rate-limiter.middleware';
import { playAltBillingService } from '../services/play-billing/play-alt-billing.instance';
import { PlayAltBillingError } from '../services/play-billing/play-alt-billing.errors';
import { MAX_TOKEN_LENGTH } from '../services/play-billing/play-alt-billing.service';
import { logger } from '../utils/logger';

const router = Router();

const intentSchema = z.object({ priceId: z.string().min(1).max(255) });

const checkoutSchema = z.object({
  nonce: z.string().regex(/^[0-9a-f]{64}$/, 'nonce must be 64 hex characters'),
  externalTransactionToken: z.string().trim().min(1).max(MAX_TOKEN_LENGTH),
});

function validationError(res: Response, error: z.ZodError): void {
  // Field names and messages only: never echo the submitted values (nonce, token).
  res.status(400).json({
    success: false,
    error: 'validation_error',
    message: 'Invalid request data',
    details: error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
  });
}

function sendError(res: Response, error: unknown, context: string, userId?: string): void {
  if (error instanceof PlayAltBillingError) {
    res.status(error.status).json({ success: false, error: error.code, message: error.message });
    return;
  }
  logger.error(`[PlayAltBilling] ${context} failed`, { userId, error: (error as Error)?.message });
  res.status(500).json({ success: false, error: 'internal_error', message: 'Failed to start the purchase' });
}

router.get('/status', (_req: Request, res: Response) => {
  res.json({ success: true, data: { enabled: playAltBillingService.isEnabled() } });
});

router.post(
  '/intent',
  authenticate,
  rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 }),
  async (req: Request, res: Response) => {
    const parsed = intentSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    try {
      const data = await playAltBillingService.createIntent(req.user!.userId, parsed.data.priceId);
      res.status(201).json({ success: true, data });
    } catch (error) {
      sendError(res, error, 'Intent', req.user?.userId);
    }
  }
);

router.post(
  '/checkout',
  // No JWT: the nonce authorizes the call. Strict per-IP limit on top of the 256-bit single-use nonce.
  rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 }),
  async (req: Request, res: Response) => {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    try {
      const data = await playAltBillingService.createCheckout(parsed.data.nonce, parsed.data.externalTransactionToken);
      res.status(201).json({ success: true, data });
    } catch (error) {
      sendError(res, error, 'Checkout');
    }
  }
);

export default router;
