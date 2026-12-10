import { createHash } from 'crypto';
import webpush from 'web-push';
import { prisma as defaultPrisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { isAllowedPushEndpoint } from './push-endpoint';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface SubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
}

interface PushNotificationServiceOptions {
  sender?: typeof webpush;
  env?: Record<string, string | undefined>;
  prisma?: typeof defaultPrisma;
}

const PUSH_TTL_SECONDS = 24 * 3600;

/** Short, non-reversible tag for logging; never log the endpoint URL or keys. */
const shortHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 8);

export class PushNotificationService {
  private readonly sender: typeof webpush;
  private readonly db: typeof defaultPrisma;
  private readonly publicKey: string | null;
  private readonly enabled: boolean;

  constructor(options: PushNotificationServiceOptions = {}) {
    const env = options.env ?? process.env;
    this.sender = options.sender ?? webpush;
    this.db = options.prisma ?? defaultPrisma;

    const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
    this.enabled = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT);
    this.publicKey = this.enabled ? (VAPID_PUBLIC_KEY as string) : null;

    if (this.enabled) {
      this.sender.setVapidDetails(
        VAPID_SUBJECT as string,
        VAPID_PUBLIC_KEY as string,
        VAPID_PRIVATE_KEY as string
      );
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getPublicKey(): string | null {
    return this.publicKey;
  }

  async subscribe(userId: string, sub: SubscriptionInput): Promise<void> {
    // Defence in depth: the route validates too, but never store an endpoint we would not send to.
    if (!isAllowedPushEndpoint(sub.endpoint)) throw new Error('Push endpoint host is not allowed');
    await this.db.pushSubscription.upsert({
      where: { endpoint: sub.endpoint },
      create: {
        userId,
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        userAgent: sub.userAgent,
      },
      update: {
        userId,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        userAgent: sub.userAgent,
      },
    });
  }

  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.db.pushSubscription.deleteMany({ where: { endpoint, userId } });
  }

  async sendToUser(userId: string, payload: PushPayload): Promise<{ sent: number; removed: number }> {
    if (!this.enabled) return { sent: 0, removed: 0 };

    const subs = await this.db.pushSubscription.findMany({ where: { userId } });
    const body = JSON.stringify(payload);

    const results = await Promise.allSettled(
      subs.map(async (s) => {
        try {
          await this.sender.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            body,
            { TTL: PUSH_TTL_SECONDS }
          );
          await this.db.pushSubscription.update({
            where: { id: s.id },
            data: { lastUsedAt: new Date() },
          });
          return 'sent' as const;
        } catch (err) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          if (statusCode === 404 || statusCode === 410) {
            await this.db.pushSubscription.deleteMany({ where: { id: s.id } });
            return 'removed' as const;
          }
          logger.warn('[Push] Send failed', { sub: shortHash(s.endpoint), statusCode });
          return 'failed' as const;
        }
      })
    );

    let sent = 0;
    let removed = 0;
    for (const r of results) {
      if (r.status !== 'fulfilled') continue;
      if (r.value === 'sent') sent++;
      else if (r.value === 'removed') removed++;
    }
    return { sent, removed };
  }
}
