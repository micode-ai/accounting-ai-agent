import { prisma } from '../../lib/prisma';
import { redis } from '../../lib/redis';
import { getStripeClient, isStripeConfigured } from '../../config/stripe.config';
import { subscriptionService } from '../subscription.instance';
import { telegramService } from '../telegram.instance';
import { logger } from '../../utils/logger';
import { GooglePlayPublisherClient, parseServiceAccount } from './google-play-publisher.client';
import { PlayAltBillingService } from './play-alt-billing.service';
import { PlayAltBillingJob } from './play-alt-billing.job';

const serviceAccount = parseServiceAccount(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
if (process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON && !serviceAccount) {
  logger.error('[PlayAltBilling] GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is set but is not a usable service-account key (base64 JSON)');
}

export const playAltBillingService = new PlayAltBillingService({
  prisma,
  redis,
  getStripe: getStripeClient,
  isStripeConfigured,
  subscriptions: subscriptionService,
  google: serviceAccount ? new GooglePlayPublisherClient(serviceAccount) : null,
  packageName: process.env.GOOGLE_PLAY_PACKAGE_NAME || 'pl.eksiegowyai.twa',
  isFlagOn: () => process.env.PLAY_ALT_BILLING_ENABLED === 'true',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3001',
  alert: (lines) => telegramService.notifyPlayBillingAlert(lines),
});

/** Started from index.ts only when reporting is possible (Google credentials configured). */
export const playAltBillingJob = playAltBillingService.canReport()
  ? new PlayAltBillingJob(playAltBillingService, redis)
  : null;
