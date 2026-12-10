'use client';

import { useState } from 'react';
import { Bell, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useReminders } from '@/hooks/useReminders';
import type { CustomReminderInput } from '@/types/reminders.types';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';
import { AddReminderForm } from './AddReminderForm';
import { ReminderRow } from './ReminderRow';

const translations: Record<string, typeof enTranslations> = {
  en: enTranslations,
  pl: plTranslations,
  ru: ruTranslations,
};

export type UseRemindersActions = Omit<ReturnType<typeof useReminders>, 'data' | 'isLoading'>;

interface ReminderListProps {
  locale: string;
  compact?: boolean;
  onAsk?: (prompt: string) => void;
}

const COMPACT_LIMIT = 5;
const linkBtn = 'text-xs text-blue-600 dark:text-blue-400 hover:underline';

export function ReminderList({ locale, compact = false, onAsk }: ReminderListProps) {
  const { data, isLoading, ...actions } = useReminders(locale);
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [hintError, setHintError] = useState(false);

  const all = translations[locale] ?? translations.en;
  const t = all.reminders as Record<string, string>;
  const promptTemplate = all.chat.taxDeadlineNudges.promptTemplate;

  if (isLoading) {
    return (
      <div className="px-3 py-2 space-y-1.5">
        {[...Array(2)].map((_, i) => (
          <div key={i} className="animate-pulse h-9 bg-gray-200 dark:bg-gray-700 rounded-lg" />
        ))}
      </div>
    );
  }

  const items = data?.items ?? [];
  const active = items.filter((i) => i.status === 'open' || i.status === 'suggested');
  const done = items.filter((i) => i.status === 'done' || i.status === 'paid');
  const shown = compact ? active.slice(0, COMPACT_LIMIT) : active;
  const hidden = data?.hidden ?? [];
  const showVatHint = !!data?.hints.some((h) => h.key === 'not-vat-payer');

  const row = (item: (typeof items)[number]) => (
    <ReminderRow
      key={item.key}
      item={item}
      t={t}
      actions={actions}
      onAsk={onAsk}
      promptTemplate={promptTemplate}
    />
  );

  const hideVat = async () => {
    setHintError(false);
    try {
      // A non-VAT payer files neither VAT-7 nor VAT-UE
      await actions.setOptOut('vat-7', true);
      await actions.setOptOut('vat-ue', true);
      await actions.dismissHint('not-vat-payer');
    } catch {
      setHintError(true);
    }
  };
  const keepVat = async () => {
    setHintError(false);
    try {
      await actions.dismissHint('not-vat-payer');
    } catch {
      setHintError(true);
    }
  };

  const body = (
    <>
      <div className="flex items-center gap-1.5 mb-1.5">
        <Bell className="w-3.5 h-3.5 text-gray-400 shrink-0" />
        <span className="flex-1 min-w-0 truncate text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide">
          {t.title}
        </span>
      </div>

      {showVatHint && (
        <div className="mb-1.5 p-2 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 text-xs text-gray-800 dark:text-gray-200">
          <p className="break-words">{t.vatHint}</p>
          <div className="flex flex-wrap gap-2 mt-1">
            <button type="button" className={linkBtn} onClick={hideVat}>
              {t.hideVat}
            </button>
            <button type="button" className={linkBtn} onClick={keepVat}>
              {t.keep}
            </button>
          </div>
          {hintError && <p className="text-red-600 dark:text-red-400">{t.errorGeneric}</p>}
        </div>
      )}

      {shown.length === 0 && !adding && (
        <p className="px-2 py-1 text-xs text-gray-500 dark:text-gray-400">{t.empty}</p>
      )}
      <div className="space-y-1">{shown.map(row)}</div>

      {done.length > 0 && (
        <div className="mt-1.5">
          <button
            type="button"
            onClick={() => setShowDone((v) => !v)}
            aria-expanded={showDone}
            className="flex items-center gap-1 px-2 text-xs text-gray-500 dark:text-gray-400"
          >
            {showDone ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            {t.doneSection.replace('{n}', String(done.length))}
          </button>
          {showDone && <div className="space-y-1 mt-1">{done.map(row)}</div>}
        </div>
      )}

      {hidden.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 mt-1.5 text-xs text-gray-500 dark:text-gray-400">
          <span>{t.hidden.replace('{groups}', hidden.map((h) => h.label).join(', '))}</span>
          {hidden.map((h) => (
            <button
              key={h.ruleGroup}
              type="button"
              className={linkBtn}
              aria-label={t.showGroup.replace('{group}', h.label)}
              onClick={() => actions.setOptOut(h.ruleGroup, false).catch(() => undefined)}
            >
              {t.show} {h.label}
            </button>
          ))}
        </div>
      )}

      <div className="mt-1.5">
        {adding ? (
          <AddReminderForm
            t={t}
            onSubmit={async (input) => {
              // Add mode validates and always sends title + date
              await actions.addCustom(input as CustomReminderInput);
              setAdding(false);
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <button type="button" onClick={() => setAdding(true)} className={cn(linkBtn, 'flex items-center gap-1 px-2')}>
            <Plus className="w-3 h-3" />
            {t.add}
          </button>
        )}
      </div>
    </>
  );

  if (compact) return <div className="px-3 py-2">{body}</div>;
  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-100 dark:border-gray-700 p-3">
      {body}
    </div>
  );
}
