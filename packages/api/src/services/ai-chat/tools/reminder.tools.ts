/**
 * Reminder Tools
 * LangChain tools to list, add and mark the user's reminders (tax deadlines + custom)
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { getRemindersTranslations, Locale } from '../../../i18n';
import { RULE_GROUPS } from '../../tax-calendar.service';
import type { RemindersService } from '../../reminders/reminders.service';
import { ReminderNotFoundError, ReminderValidationError } from '../../reminders/reminders.types';
import { formatRemindersList } from '../formatters';

export const REMINDER_TOOL_NAMES = ['get_reminders', 'set_reminder_status', 'add_reminder', 'set_reminder_applicable'] as const;

function errorText(error: unknown, locale: Locale, fallback: string): string {
  const t = getRemindersTranslations(locale);
  if (error instanceof ReminderNotFoundError) return `Error: ${t.errorNotFound}`;
  if (error instanceof ReminderValidationError) return `Error: ${error.message}`;
  logger.error('Reminder tool failed', { error });
  return `Error: ${fallback}`;
}

export function createReminderTools(
  remindersService: Pick<RemindersService, 'list' | 'setStatus' | 'createCustom' | 'setOptOut'>,
  userId: string,
  locale: Locale,
): StructuredToolInterface[] {
  const t = getRemindersTranslations(locale);

  const getReminders = (tool as any)(
    async ({ daysAhead }: { daysAhead?: number | null }) => {
      try {
        const to = new Date();
        to.setDate(to.getDate() + (daysAhead || 30));
        const list = await remindersService.list(userId, { locale, to });
        return formatRemindersList(list, locale);
      } catch (error) {
        return errorText(error, locale, t.errorFetch);
      }
    },
    {
      name: REMINDER_TOOL_NAMES[0],
      description:
        'Get the user\'s reminders and deadlines: statutory tax deadlines (VAT-7, ZUS, PIT, CIT...), wFirma terms and custom reminders, with status (done, paid, suggested payment match, open) and a key for each item. THE tool for "what reminders/deadlines do I have", "какие у меня напоминания/сроки", "jakie mam przypomnienia/terminy". Default window: overdue items from the last 31 days up to 30 days ahead. Keys in the result are used by set_reminder_status.',
      schema: z.object({
        daysAhead: z.number().int().min(1).max(90).nullable().optional().describe('How many days ahead to look (1-90, default 30)'),
      }),
    },
  );

  const setStatus = (tool as any)(
    async ({ key, status }: { key: string; status: 'done' | 'open' }) => {
      try {
        await remindersService.setStatus(userId, key, status);
        return t.statusSet.replace('{status}', status === 'done' ? t.statusDone : t.statusOpen);
      } catch (error) {
        return errorText(error, locale, t.errorGeneric);
      }
    },
    {
      name: REMINDER_TOOL_NAMES[1],
      description:
        'Mark a reminder as done or reopen it. Requires the reminder key exactly as returned by get_reminders (call get_reminders first if the key is unknown).',
      schema: z.object({
        key: z.string().min(1).describe('Reminder key from get_reminders'),
        status: z.enum(['done', 'open']).describe('done = completed, open = not done'),
      }),
    },
  );

  const addReminder = (tool as any)(
    async ({ title, date, repeat, note }: { title: string; date: string; repeat?: 'none' | 'monthly' | null; note?: string | null }) => {
      try {
        await remindersService.createCustom(userId, {
          title,
          date,
          repeat: repeat || undefined,
          note: note || undefined,
        });
        return t.added.replace('{title}', title).replace('{date}', date);
      } catch (error) {
        return errorText(error, locale, t.errorGeneric);
      }
    },
    {
      name: REMINDER_TOOL_NAMES[2],
      description:
        'Create a custom reminder for the user (default way to remember a date or deadline). Use add_term only when the user explicitly asks for the wFirma terminarz.',
      schema: z.object({
        title: z.string().min(1).max(120).describe('Reminder title (1-120 chars)'),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Date in YYYY-MM-DD format'),
        repeat: z.enum(['none', 'monthly']).nullable().optional().describe('Repeat: none (default) or monthly'),
        note: z.string().max(500).nullable().optional().describe('Optional note (max 500 chars)'),
      }),
    },
  );

  const setApplicable = (tool as any)(
    async ({ ruleGroup, applicable }: { ruleGroup: string; applicable: boolean }) => {
      try {
        await remindersService.setOptOut(userId, ruleGroup, !applicable);
        return (applicable ? t.optedIn : t.optedOut).replace('{group}', ruleGroup);
      } catch (error) {
        return errorText(error, locale, t.errorGeneric);
      }
    },
    {
      name: REMINDER_TOOL_NAMES[3],
      description:
        'Hide or show a whole group of statutory tax reminders that does not apply to the user (e.g. not a CIT payer). applicable=false hides the group, applicable=true shows it again.',
      schema: z.object({
        ruleGroup: z.enum(RULE_GROUPS as [string, ...string[]]).describe('Tax reminder group'),
        applicable: z.boolean().describe('false = hide this group, true = show it'),
      }),
    },
  );

  return [getReminders, setStatus, addReminder, setApplicable];
}
