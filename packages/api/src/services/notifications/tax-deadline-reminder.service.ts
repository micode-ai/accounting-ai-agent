/**
 * Tax Deadline Reminder Service
 *
 * Runs hourly. Once per day (at TAX_REMINDER_HOUR, default 09:00) sends a
 * plain-text Telegram reminder to every linked user whose `reminderEnabled`
 * flag is true, for each tax deadline due in exactly `reminderLeadDays` days.
 * The same daily run also sends Web Push reminders to users with
 * `pushRemindersEnabled` and at least one push subscription, using
 * `pushReminderLeadDays`. Each channel runs only when it is available.
 */

import { prisma } from '../../lib/prisma';
import { redis } from '../../lib/redis';
import { logger } from '../../utils/logger';
import { formatDateKey } from '../tax-calendar.service';
import { Locale } from '../../i18n';
import { TelegramBotService } from '../telegram-bot/telegram-bot.service';
import { PushNotificationService } from './push-notification.service';
import type { ReminderPaymentSync } from '../reminders/reminder-payment-sync';
import type { RemindersService } from '../reminders/reminders.service';
import type { ReminderItem } from '../reminders/reminders.types';

const REMIND_HOUR = parseInt(process.env.TAX_REMINDER_HOUR ?? '9', 10);
const CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

// These fields exist in the DB after migration but aren't in the generated Prisma client yet.
// Remove these casts after running `prisma generate`.
type TelegramLinkWithReminders = {
  id: string;
  userId: string;
  telegramUserId: string;
  reminderEnabled: boolean;
  reminderLeadDays: number;
  user: { locale: string };
};

export class TaxDeadlineReminderService {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly telegramBotService: TelegramBotService,
    private readonly pushNotificationService: PushNotificationService,
    private readonly reminders: Pick<RemindersService, 'dueForNotification'>,
    private readonly reminderPaymentSync?: ReminderPaymentSync,
    /** HR payroll checks notice (urgent items to admins); same daily run, same channel switches. */
    private readonly hrChecksNotifier?: { runDaily(now: Date): Promise<void> }
  ) {}

  start(): void {
    this.tick().catch((err) =>
      logger.error('[TaxReminder] Tick error on start', { error: (err as Error).message })
    );
    this.timer = setInterval(() => {
      this.tick().catch((err) =>
        logger.error('[TaxReminder] Tick error', { error: (err as Error).message })
      );
    }, CHECK_INTERVAL_MS);
    logger.info('[TaxReminder] Tax deadline reminder service started');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (!this.telegramBotService.isInitialized() && !this.pushNotificationService.isEnabled()) return;

    const now = new Date();
    if (now.getHours() !== REMIND_HOUR) return;

    const dayKey = formatDateKey(now);
    const redisKey = `tax:reminders:sent:${dayKey}`;

    const alreadySent = await redis.get(redisKey);
    if (alreadySent) return;

    // Mark before sending to prevent duplicate runs within the same hour
    await redis.setEx(redisKey, 25 * 60 * 60, '1');

    await this.runDaily(now);
  }

  /** Sends the day's reminders on every available channel. Runs after the hour + dedup checks. */
  async runDaily(now: Date): Promise<void> {
    logger.info('[TaxReminder] Sending daily tax deadline reminders');
    if (this.reminderPaymentSync) {
      try {
        await this.reminderPaymentSync.runForAllConnected(now);
      } catch (err) {
        logger.error('[TaxReminder] Payment status sync failed', { error: (err as Error).message });
      }
    }
    if (this.hrChecksNotifier) {
      try {
        await this.hrChecksNotifier.runDaily(now);
      } catch (err) {
        logger.error('[TaxReminder] HR checks notice failed', { error: (err as Error).message });
      }
    }
    if (this.telegramBotService.isInitialized()) {
      try {
        await this.sendTelegramReminders(now);
      } catch (err) {
        logger.error('[TaxReminder] Telegram reminders failed', { error: (err as Error).message });
      }
    }
    if (this.pushNotificationService.isEnabled()) {
      try {
        await this.sendPushReminders(now);
      } catch (err) {
        logger.error('[TaxReminder] Push reminders failed', { error: (err as Error).message });
      }
    }
  }

  private async sendTelegramReminders(now: Date): Promise<void> {
    const links = (await prisma.telegramLink.findMany({
      where: { reminderEnabled: true } as object,
      include: { user: { select: { locale: true } } },
    })) as unknown as TelegramLinkWithReminders[];

    logger.info(`[TaxReminder] Processing ${links.length} users with reminders enabled`);

    for (const link of links) {
      try {
        await this.processUserReminder(now, {
          telegramUserId: link.telegramUserId,
          reminderLeadDays: link.reminderLeadDays,
          userId: link.userId,
          locale: link.user.locale,
        });
      } catch (err) {
        logger.error('[TaxReminder] Failed to send reminder for user', {
          userId: link.userId,
          error: (err as Error).message,
        });
      }
    }
  }

  private async sendPushReminders(now: Date): Promise<void> {
    const users = await prisma.user.findMany({
      where: { pushRemindersEnabled: true, deletedAt: null, pushSubscriptions: { some: {} } },
      select: { id: true, locale: true, pushReminderLeadDays: true },
    });

    logger.info(`[TaxReminder] Processing ${users.length} users with push reminders enabled`);

    for (const user of users) {
      try {
        const locale = (user.locale as Locale) || 'pl';
        const leadDays = user.pushReminderLeadDays;
        const matching = await this.reminders.dueForNotification(user.id, this.targetDate(now, leadDays), locale);
        if (matching.length === 0) continue;

        await this.pushNotificationService.sendToUser(user.id, {
          title: this.formatPushTitle(leadDays, locale),
          body: matching.map((d) => `${d.title} — ${this.formatDate(this.parseDate(d.date), locale)}`).join('\n'),
          url: '/chat',
          tag: `tax-${formatDateKey(this.targetDate(now, leadDays))}`,
        });

        logger.info('[TaxReminder] Push reminder sent', {
          userId: user.id,
          deadlines: matching.map((d) => d.title),
          leadDays,
        });
      } catch (err) {
        logger.error('[TaxReminder] Failed to send push reminder for user', {
          userId: user.id,
          error: (err as Error).message,
        });
      }
    }
  }

  private async processUserReminder(
    now: Date,
    opts: {
      telegramUserId: string;
      reminderLeadDays: number;
      userId: string;
      locale: string;
    }
  ): Promise<void> {
    const { telegramUserId, reminderLeadDays, userId } = opts;
    const locale = (opts.locale as Locale) || 'pl';

    const matching = await this.reminders.dueForNotification(userId, this.targetDate(now, reminderLeadDays), locale);

    if (matching.length === 0) return;

    const message = this.formatReminderMessage(matching, reminderLeadDays, locale);
    await this.telegramBotService.sendProactiveMessage(telegramUserId, message);

    logger.info('[TaxReminder] Reminder sent', {
      userId,
      deadlines: matching.map((d) => d.title),
      leadDays: reminderLeadDays,
    });
  }

  private targetDate(now: Date, leadDays: number): Date {
    const target = new Date(now);
    target.setHours(0, 0, 0, 0);
    target.setDate(target.getDate() + leadDays);
    return target;
  }

  /** 'YYYY-MM-DD' to a local-midnight Date. */
  private parseDate(iso: string): Date {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  private formatPushTitle(leadDays: number, locale: Locale): string {
    if (locale === 'pl') return leadDays === 1 ? 'Terminy podatkowe jutro' : `Terminy podatkowe za ${leadDays} dni`;
    if (locale === 'ru') {
      return leadDays === 1 ? 'Налоговые сроки завтра' : `Налоговые сроки через ${leadDays} ${this.ruDaysWord(leadDays)}`;
    }
    return leadDays === 1 ? 'Tax deadlines tomorrow' : `Tax deadlines in ${leadDays} days`;
  }

  private ruDaysWord(n: number): string {
    const mod100 = n % 100;
    const mod10 = n % 10;
    if (mod100 >= 11 && mod100 <= 14) return 'дней';
    if (mod10 === 1) return 'день';
    if (mod10 >= 2 && mod10 <= 4) return 'дня';
    return 'дней';
  }

  private formatReminderMessage(deadlines: ReminderItem[], leadDays: number, locale: Locale): string {
    const lines: string[] = [];

    if (locale === 'pl') {
      const daysWord = leadDays === 1 ? 'jutro' : `za ${leadDays} dni`;
      lines.push('⚠️ Przypomnienie podatkowe');
      lines.push('');
      lines.push(`Zbliżające się terminy (${daysWord}):`);
      lines.push('');
      for (const d of deadlines) {
        lines.push(d.description ? `• ${d.title} — ${d.description}` : `• ${d.title}`);
        lines.push(`  📅 ${this.formatDate(this.parseDate(d.date), locale)}`);
      }
      lines.push('');
      lines.push('Aby uzyskać pomoc z przygotowaniem deklaracji, napisz /new lub wyślij wiadomość.');
    } else if (locale === 'ru') {
      const daysWord = leadDays === 1 ? 'завтра' : `через ${leadDays} дня`;
      lines.push('⚠️ Напоминание о налоговых сроках');
      lines.push('');
      lines.push(`Приближающиеся сроки (${daysWord}):`);
      lines.push('');
      for (const d of deadlines) {
        lines.push(d.description ? `• ${d.title} — ${d.description}` : `• ${d.title}`);
        lines.push(`  📅 ${this.formatDate(this.parseDate(d.date), locale)}`);
      }
      lines.push('');
      lines.push('Для помощи с подготовкой деклараций напишите /new или отправьте сообщение.');
    } else {
      const daysWord = leadDays === 1 ? 'tomorrow' : `in ${leadDays} days`;
      lines.push('⚠️ Tax deadline reminder');
      lines.push('');
      lines.push(`Upcoming deadlines (${daysWord}):`);
      lines.push('');
      for (const d of deadlines) {
        lines.push(d.description ? `• ${d.title} — ${d.description}` : `• ${d.title}`);
        lines.push(`  📅 ${this.formatDate(this.parseDate(d.date), locale)}`);
      }
      lines.push('');
      lines.push('To get help preparing these filings, send /new or type your question.');
    }

    return lines.join('\n');
  }

  private formatDate(date: Date, locale: Locale): string {
    const localeMap: Record<Locale, string> = {
      pl: 'pl-PL',
      en: 'en-GB',
      ru: 'ru-RU',
    };
    return date.toLocaleDateString(localeMap[locale] ?? 'pl-PL', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }
}
