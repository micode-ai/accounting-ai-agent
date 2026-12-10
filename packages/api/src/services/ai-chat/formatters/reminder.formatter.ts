/**
 * Reminder Formatter
 * Formats reminders for AI responses (localized)
 */

import type { RemindersList, ReminderItem } from '../../reminders/reminders.types';
import { getRemindersTranslations, Locale } from '../../../i18n';

const STATUS_MARK: Record<ReminderItem['status'], string> = {
  done: '✅',
  paid: '💳',
  suggested: '❓',
  open: '⏳',
};

function daysLabel(daysUntil: number, locale: Locale): string {
  const t = getRemindersTranslations(locale);
  if (daysUntil === 0) return t.today;
  if (daysUntil > 0) return t.inDays.replace('{n}', String(daysUntil));
  return t.daysAgo.replace('{n}', String(-daysUntil));
}

export function formatRemindersList(list: RemindersList, locale: Locale): string {
  const t = getRemindersTranslations(locale);
  if (list.items.length === 0 && list.hidden.length === 0) return t.noReminders;

  const lines: string[] = [`**${t.title}**`, ''];
  if (list.items.length === 0) {
    lines.push(t.noReminders);
  }
  for (const it of list.items) {
    lines.push(
      `- ${STATUS_MARK[it.status]} **${it.title}** - ${it.date} (${daysLabel(it.daysUntil, locale)}) \`${it.key}\``,
    );
    if (it.status === 'suggested') lines.push(`  - ${t.suggestedNote}`);
  }
  if (list.hidden.length > 0) {
    lines.push('', `${t.hiddenLabel}: ${list.hidden.map((h) => h.label).join(', ')}`);
  }
  return lines.join('\n');
}
