'use client';

import { useState } from 'react';
import { AlertTriangle, MoreHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { urgencyBar, urgencyText } from '@/components/chat/TaxDeadlineNudges';
import type { ReminderItem } from '@/types/reminders.types';
import { AddReminderForm } from './AddReminderForm';
import type { UseRemindersActions } from './ReminderList';

interface ReminderRowProps {
  item: ReminderItem;
  t: Record<string, string>;
  actions: UseRemindersActions;
  onAsk?: (prompt: string) => void;
  promptTemplate: string;
}

const fill = (s: string, vars: Record<string, string | number>) =>
  Object.entries(vars).reduce((acc, [k, v]) => acc.replace(`{${k}}`, String(v)), s);

const btn = 'px-2 py-0.5 text-xs rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700';

export function ReminderRow({ item, t, actions, onAsk, promptTemplate }: ReminderRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [mode, setMode] = useState<'none' | 'optOut' | 'delete' | 'edit'>('none');
  const [showEvidence, setShowEvidence] = useState(false);
  const [error, setError] = useState(false);

  const checked = item.status === 'done' || item.status === 'paid';
  const hasMenu = item.kind === 'tax' ? item.canOptOut && !!item.ruleGroup : item.kind === 'custom';

  const run = async (fn: () => Promise<unknown>) => {
    setError(false);
    try {
      await fn();
      setMode('none');
      setMenuOpen(false);
    } catch {
      setError(true);
    }
  };

  if (mode === 'edit' && item.customId) {
    const id = item.customId;
    return (
      <AddReminderForm
        t={t}
        initial={{ title: item.title, note: item.description, date: item.customDate ?? item.date, repeat: item.repeat }}
        onSubmit={async (input) => {
          await actions.updateCustom(id, input);
          setMode('none');
        }}
        onCancel={() => setMode('none')}
      />
    );
  }

  const dayLabel =
    item.daysUntil === 0
      ? t.today
      : item.urgency === 'overdue'
        ? fill(t.daysOverdue, { days: Math.abs(item.daysUntil) })
        : fill(t.daysLeft, { days: item.daysUntil });
  const group = (item.ruleGroup ?? '').toUpperCase();
  const titleCls = cn(
    'flex-1 min-w-0 truncate text-left text-xs font-semibold text-gray-800 dark:text-gray-200',
    checked && 'line-through opacity-60',
  );

  return (
    <div className="rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700/60">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <span className={cn('w-1 h-6 rounded-full shrink-0', urgencyBar[item.urgency])} />
        <input
          type="checkbox"
          className="shrink-0"
          checked={checked}
          aria-label={fill(checked ? t.markNotDone : t.markDone, { title: item.title })}
          onChange={() => run(() => actions.setStatus(item.key, checked ? 'open' : 'done'))}
        />
        {onAsk ? (
          <button
            type="button"
            onClick={() => onAsk(fill(promptTemplate, { name: item.title, days: Math.abs(item.daysUntil) }))}
            className={titleCls}
            title={item.description || item.title}
          >
            {item.title}
          </button>
        ) : (
          <span className={titleCls} title={item.description || item.title}>
            {item.title}
          </span>
        )}
        {item.status === 'paid' ? (
          <button
            type="button"
            onClick={() => setShowEvidence((v) => !v)}
            aria-label={fill(t.showEvidence, { title: item.title })}
            className="shrink-0 text-xs font-medium text-green-700 dark:text-green-400 whitespace-nowrap"
          >
            {t.paidBadge}
          </button>
        ) : (
          !checked && (
            <span className={cn('shrink-0 text-xs font-medium whitespace-nowrap flex items-center gap-0.5', urgencyText[item.urgency])}>
              {item.urgency === 'overdue' && <AlertTriangle className="w-3 h-3" />}
              {dayLabel}
            </span>
          )
        )}
        {hasMenu && (
          <button
            type="button"
            aria-label={fill(t.moreActions, { title: item.title })}
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuOpen((v) => !v);
              setMode('none');
            }}
            className="shrink-0 p-0.5 rounded text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-600"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        )}
      </div>

      {showEvidence && item.evidence && (
        <p className="px-2 pb-1.5 text-xs text-gray-600 dark:text-gray-400 break-words">
          {fill(t.evidence, { ...item.evidence })}
        </p>
      )}

      {item.status === 'suggested' && (
        <div className="px-2 pb-1.5 text-xs text-gray-700 dark:text-gray-300">
          <p className="break-words">{fill(t.suggestion, { title: item.title })}</p>
          <div className="flex flex-wrap gap-1.5 mt-1">
            <button type="button" className={btn} onClick={() => run(() => actions.confirmSuggestion(item.key))}>
              {t.confirm}
            </button>
            <button type="button" className={btn} onClick={() => run(() => actions.rejectSuggestion(item.key))}>
              {t.notThis}
            </button>
          </div>
        </div>
      )}

      {menuOpen && mode === 'none' && (
        <div className="flex flex-wrap gap-1.5 px-2 pb-1.5">
          {item.kind === 'tax' ? (
            <button type="button" className={btn} onClick={() => setMode('optOut')}>
              {t.notApplicable}
            </button>
          ) : (
            <>
              <button type="button" className={btn} onClick={() => setMode('edit')}>
                {t.edit}
              </button>
              <button type="button" className={btn} onClick={() => setMode('delete')}>
                {t.delete}
              </button>
            </>
          )}
        </div>
      )}

      {mode === 'optOut' && (
        <div className="px-2 pb-1.5 text-xs text-gray-700 dark:text-gray-300">
          <p className="break-words">{fill(t.optOutConfirm, { group })}</p>
          <div className="flex flex-wrap gap-1.5 mt-1">
            <button type="button" className={btn} onClick={() => run(() => actions.setOptOut(item.ruleGroup!, true))}>
              {t.confirm}
            </button>
            <button type="button" className={btn} onClick={() => setMode('none')}>
              {t.cancel}
            </button>
          </div>
        </div>
      )}

      {mode === 'delete' && (
        <div className="flex flex-wrap items-center gap-1.5 px-2 pb-1.5 text-xs text-gray-700 dark:text-gray-300">
          <span>{t.deleteConfirm}</span>
          <button type="button" className={btn} onClick={() => run(() => actions.deleteCustom(item.customId!))}>
            {t.yes}
          </button>
          <button type="button" className={btn} onClick={() => setMode('none')}>
            {t.no}
          </button>
        </div>
      )}

      {error && <p className="px-2 pb-1.5 text-xs text-red-600 dark:text-red-400">{t.errorGeneric}</p>}
    </div>
  );
}
