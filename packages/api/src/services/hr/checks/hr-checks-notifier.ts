/**
 * Daily HR checks notice: urgent payroll checks (and the stale-payout nudge) go once to every
 * admin of the scope via Telegram and Web Push. Runs inside the daily tax-reminder run.
 * Text carries a short name and the month only, never amounts.
 */

import type { PrismaClient } from '@prisma/client';
import { logger } from '../../../utils/logger';
import { getHRTranslations, type Locale } from '../../../i18n';
import { resolveHrAccess, type HrAccess } from '../hr-access';
import type { TelegramBotService } from '../../telegram-bot/telegram-bot.service';
import type { PushNotificationService } from '../../notifications/push-notification.service';
import { isChecksAdmin, type HrChecksService } from './hr-checks.service';
import { formatChecksNotification } from './text';

const CHECKS_PATH = '/hr?tab=checks';
const LOCALES = new Set(['pl', 'en', 'ru']);

const RECIPIENT_SELECT = {
  id: true,
  locale: true,
  pushRemindersEnabled: true,
  telegramLink: { select: { telegramUserId: true, reminderEnabled: true } },
  _count: { select: { pushSubscriptions: true } },
} as const;

interface Recipient {
  id: string;
  locale: string;
  pushRemindersEnabled: boolean;
  telegramLink: { telegramUserId: string; reminderEnabled: boolean } | null;
  _count: { pushSubscriptions: number };
}

export interface HrChecksNotifierDeps {
  prisma: PrismaClient;
  checks: Pick<HrChecksService, 'pendingNotifications' | 'markNotified'>;
  telegram: Pick<TelegramBotService, 'isInitialized' | 'sendProactiveMessage'>;
  push: Pick<PushNotificationService, 'isEnabled' | 'sendToUser'>;
  resolveAccess?: (userId: string) => Promise<HrAccess>;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export class HrChecksNotifier {
  private readonly resolveAccess: (userId: string) => Promise<HrAccess>;

  constructor(private readonly deps: HrChecksNotifierDeps) {
    this.resolveAccess = deps.resolveAccess ?? ((userId) => resolveHrAccess(deps.prisma, userId));
  }

  async runDaily(now: Date): Promise<void> {
    const scopes = await this.adminScopes();
    let items = 0;
    let sent = 0;
    for (const { access, admins } of scopes.values()) {
      try {
        const pending = await this.deps.checks.pendingNotifications(access);
        if (!pending.length) continue;
        items += pending.length;
        let delivered = false;
        for (const admin of admins) {
          const locale = (LOCALES.has(admin.locale) ? admin.locale : 'pl') as Locale;
          const { title, body } = formatChecksNotification(pending, locale);
          if (await this.send(admin, title, body, now, getHRTranslations(locale).checks.openHint)) {
            delivered = true;
            sent += 1;
          }
        }
        if (delivered) await this.deps.checks.markNotified(access, pending.map((i) => i.key));
      } catch (err) {
        logger.error('[HrChecks] Scope notification failed', { userId: access.userId, error: (err as Error).name });
      }
    }
    logger.info('[HrChecks] Daily notice done', { scopes: scopes.size, items, sent });
  }

  /** Admins grouped by HR scope: active organization admins, plus owners of personal records. */
  private async adminScopes(): Promise<Map<string, { access: HrAccess; admins: Recipient[] }>> {
    const { prisma } = this.deps;
    const orgAdmins = (await prisma.user.findMany({
      where: { orgRole: 'admin', orgMembershipStatus: 'active', deletedAt: null, organization: { employees: { some: {} } } },
      select: RECIPIENT_SELECT,
    })) as Recipient[];
    const owners = await prisma.employee.findMany({
      where: { organizationId: null, userId: { not: null } },
      select: { userId: true },
      distinct: ['userId'],
    });
    const ownerIds = owners.map((o) => o.userId).filter((id): id is string => !!id);
    const personal = ownerIds.length
      ? ((await prisma.user.findMany({ where: { id: { in: ownerIds }, deletedAt: null }, select: RECIPIENT_SELECT })) as Recipient[])
      : [];

    const scopes = new Map<string, { access: HrAccess; admins: Recipient[] }>();
    for (const user of [...orgAdmins, ...personal]) {
      const access = await this.resolveAccess(user.id);
      if (!isChecksAdmin(access)) continue;
      const key = access.organizationId ? `org:${access.organizationId}` : `user:${access.userId}`;
      const scope = scopes.get(key) ?? { access, admins: [] };
      if (!scope.admins.some((a) => a.id === user.id)) scope.admins.push(user);
      scopes.set(key, scope);
    }
    return scopes;
  }

  /** True when at least one channel delivered. Channels follow the user's reminder switches. */
  private async send(user: Recipient, title: string, body: string, now: Date, hint: string): Promise<boolean> {
    const { telegram, push } = this.deps;
    let ok = false;
    if (telegram.isInitialized() && user.telegramLink?.reminderEnabled) {
      try {
        // A relative path is useless in Telegram: without FRONTEND_URL, name the place instead.
        const frontend = (process.env.FRONTEND_URL ?? '').trim().replace(/\/+$/, '');
        const where = frontend ? `${frontend}${CHECKS_PATH}` : hint;
        await telegram.sendProactiveMessage(user.telegramLink.telegramUserId, `⚠️ ${title}\n\n${body}\n\n${where}`);
        ok = true;
      } catch (err) {
        logger.warn('[HrChecks] Telegram notice failed', { userId: user.id, error: (err as Error).name });
      }
    }
    if (push.isEnabled() && user.pushRemindersEnabled && user._count.pushSubscriptions > 0) {
      try {
        const res = await push.sendToUser(user.id, { title, body, url: CHECKS_PATH, tag: `hr-checks-${dayKey(now)}` });
        if (res.sent > 0) ok = true;
      } catch (err) {
        logger.warn('[HrChecks] Push notice failed', { userId: user.id, error: (err as Error).name });
      }
    }
    return ok;
  }
}
