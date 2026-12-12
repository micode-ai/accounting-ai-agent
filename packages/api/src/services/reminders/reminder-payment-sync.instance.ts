import { prisma } from '../../lib/prisma';
import { taxCalendarService } from '../tax-calendar.instance';
import { aiBudget } from '../ai-budget/ai-budget.instance';
import { remindersService } from './reminders.instance';
import { ReminderPaymentSync } from './reminder-payment-sync';

/** Null when the AI Budget integration is not configured. */
export const reminderPaymentSync = aiBudget
  ? new ReminderPaymentSync({
      prisma,
      taxCalendar: taxCalendarService,
      reminders: remindersService,
      accounts: aiBudget.accounts,
      repo: aiBudget.repo,
    })
  : null;
