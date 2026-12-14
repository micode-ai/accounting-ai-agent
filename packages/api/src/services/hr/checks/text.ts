/**
 * Plain-words text for payroll checks in chat and notifications. No amounts here: chats are
 * shared within the organization and notification payloads leave our servers.
 */

import { getHRTranslations, type Locale } from '../../../i18n';
import type { HrCheckItem, HrCheckType } from './types';
import type { HrChecksResult } from './hr-checks.service';

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

/** Telegram (4096 chars) and Web Push (~4 KB) limits: list a few, count the rest. */
const NOTIFY_LINES = 8;

export function checkLabel(type: HrCheckType, locale: Locale): string {
  return getHRTranslations(locale).checks[`type_${type}`];
}

/** "Anna Testowa" → "Anna T." */
export function shortName(full: string): string {
  const [first, ...rest] = full.trim().split(/\s+/);
  const last = rest.join(' ');
  return last ? `${first} ${last[0]}.` : first;
}

function line(i: HrCheckItem, locale: Locale, name: (n: string) => string): string {
  const t = getHRTranslations(locale).checks;
  const parts = [checkLabel(i.type, locale)];
  if (i.employeeName) parts.push(name(i.employeeName));
  if (i.type === 'unpaid_stale') parts.push(t.staleHint);
  if (i.type === 'unknown_person') parts.push(t.heldRows);
  return `${parts.join(' — ')}${i.period ? ` (${i.period})` : ''}`;
}

export function formatChecksForChat(result: HrChecksResult, locale: Locale): string {
  const t = getHRTranslations(locale).checks;
  if (!result.items.length) return t.none;
  const lines = [`**${t.title}**`, ''];
  for (const i of result.items) {
    lines.push(`- ${i.severity === 'urgent' ? `**${t.urgentNote}:** ` : ''}${line(i, locale, (n) => n)}`);
  }
  if (result.muted.length) lines.push('', `${t.muted}: ${result.muted.map((m) => m.name).join(', ')}`);
  lines.push('', t.openHint);
  return lines.join('\n');
}

export function formatChecksNotification(items: HrCheckItem[], locale: Locale): { title: string; body: string } {
  const t = getHRTranslations(locale).checks;
  return {
    title: fill(t.notifyTitle, { n: items.length }),
    body: [
      ...items.slice(0, NOTIFY_LINES).map((i) => `• ${line(i, locale, shortName)}`),
      ...(items.length > NOTIFY_LINES ? [fill(t.more, { n: items.length - NOTIFY_LINES })] : []),
    ].join('\n'),
  };
}
