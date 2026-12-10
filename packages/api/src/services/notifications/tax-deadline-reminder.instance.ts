/**
 * Tax Deadline Reminder Service - Singleton Instance
 */

import { TaxDeadlineReminderService } from './tax-deadline-reminder.service';
import { telegramBotService } from '../telegram-bot/telegram-bot.instance';
import { pushNotificationService } from './push-notification.instance';
import { reminderPaymentSync } from '../reminders/reminder-payment-sync.instance';

export const taxDeadlineReminderService = new TaxDeadlineReminderService(
  telegramBotService,
  pushNotificationService,
  reminderPaymentSync ?? undefined
);
