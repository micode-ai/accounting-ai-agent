import { Router } from 'express';
import { userController } from '../controllers/user.controller';
import { userAnalyticsController } from '../controllers/user-analytics.controller';
import { deleteMyAccount } from '../controllers/account-deletion.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { rateLimiter } from '../middleware/rate-limiter.middleware';

const router = Router();

/**
 * GET /api/users/locale
 * Get user's preferred locale by email
 */
router.get('/locale', userController.getUserLocale.bind(userController));

/**
 * GET /api/users/me/analytics
 * Get personal AI usage analytics for the authenticated user
 */
router.get(
  '/me/analytics',
  authenticateToken,
  rateLimiter({ windowMs: 15 * 60 * 1000, max: 60 }),
  userAnalyticsController.getMyAnalytics.bind(userAnalyticsController)
);

/**
 * DELETE /api/users/me
 * Delete (anonymize + purge) the authenticated user's account. Body: { confirmEmail, password? }
 */
router.delete(
  '/me',
  authenticateToken,
  rateLimiter({ windowMs: 15 * 60 * 1000, max: 5 }),
  deleteMyAccount
);

export default router;
