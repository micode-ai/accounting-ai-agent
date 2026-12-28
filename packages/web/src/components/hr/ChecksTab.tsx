'use client';

import React, { useState } from 'react';
import { useHrChecks, useHrMutations } from '@/hooks/useHr';
import type { HrCheckItem } from '@/types/hr.types';
import { useHrT, fill, errorText, type HrT } from './i18n';
import { formatPln } from './money';

interface Props {
  /** Switch to another /hr tab, optionally on a payroll month. */
  onNavigate: (tab: string, period?: string) => void;
}

const PAYROLL_TYPES = new Set(['reconciliation', 'missing_month', 'gross_jump', 'unpaid', 'reimport_changed']);

function facts(i: HrCheckItem, t: HrT['checks'], money: (n: number | null | undefined) => string): string[] {
  const field = (f: keyof HrT['checks']['fields']) => t.fields[f];
  const out: string[] = [];
  for (const m of i.mismatches ?? []) out.push(fill(t.wfirmaVsOurs, { field: field(m.field), a: money(m.wfirma), b: money(m.ours) }));
  for (const c of i.changes ?? []) out.push(fill(t.change, { field: field(c.field), a: money(c.before), b: money(c.after) }));
  if (i.type === 'gross_jump') out.push(fill(t.jump, { a: money(i.grossPrev), b: money(i.grossNow) }));
  if (i.type === 'unpaid') out.push(i.list ? fill(t.list, { list: i.list }) : t.ourRow);
  if (i.type === 'unpaid_stale') {
    out.push(fill(t.rows, { n: i.rows ?? 0 }));
    out.push(i.asOf ? fill(t.stale, { date: i.asOf }) : t.staleNever);
  }
  if (i.type === 'unknown_person') out.push(fill(t.held, { n: i.held ?? 0 }));
  return out;
}

/** Payroll checks for the admin: what to look at, why, and "checked, all fine". */
export function ChecksTab({ onNavigate }: Props) {
  const { t: all, locale } = useHrT();
  const t = all.checks;
  const { data, isLoading } = useHrChecks(true);
  const { dismissCheck, undismissCheck, muteReconciliation, unmuteReconciliation } = useHrMutations();
  const [error, setError] = useState<string | null>(null);
  /** The last item marked as checked, offered for undo. */
  const [undoKey, setUndoKey] = useState<string | null>(null);
  const money = (n: number | null | undefined) => formatPln(n ?? null, locale, all.notInFile);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); } catch (e) { setError(errorText(all, e)); }
  };
  const btn = 'px-2 py-1 text-xs rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700';

  if (isLoading) return <p className="text-sm text-gray-500">{all.loading}</p>;
  const items = data?.items ?? [];
  const muted = data?.muted ?? [];

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-red-600">{error}</p>}
      {undoKey && (
        <div role="status" className="flex items-center gap-2 rounded-md bg-gray-100 dark:bg-gray-700 px-3 py-2 text-sm">
          <span>{t.hidden}</span>
          <button className={btn} onClick={() => run(async () => { await undismissCheck.mutateAsync(undoKey); setUndoKey(null); })}>{t.undo}</button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="rounded-lg bg-white dark:bg-gray-800 p-6 text-gray-600 dark:text-gray-300 shadow-sm">{t.empty}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((i) => (
            <li key={i.key} className={`rounded-lg border p-3 bg-white dark:bg-gray-800 ${i.severity === 'urgent' ? 'border-red-300 dark:border-red-700' : 'border-gray-200 dark:border-gray-700'}`}>
              <div className="flex flex-wrap items-baseline gap-2">
                {i.severity === 'urgent' && <span className="rounded bg-red-100 px-1.5 text-xs font-medium text-red-700 dark:bg-red-900/40 dark:text-red-300">{t.urgent}</span>}
                <span className="font-medium text-gray-900 dark:text-gray-100">{t.types[i.type]}</span>
                {i.employeeName && <span className="text-sm text-gray-700 dark:text-gray-200">{i.employeeName}</span>}
                {i.period && <span className="text-sm text-gray-500">{i.period}</span>}
              </div>
              {facts(i, t, money).map((f) => <p key={f} className="text-sm text-gray-600 dark:text-gray-300">{f}</p>)}
              <div className="mt-2 flex flex-wrap gap-2">
                <button className={btn} onClick={() => onNavigate(PAYROLL_TYPES.has(i.type) ? 'payroll' : 'import', PAYROLL_TYPES.has(i.type) ? i.period ?? undefined : undefined)}>{t.open}</button>
                <button className={btn} onClick={() => run(async () => { await dismissCheck.mutateAsync(i.key); setUndoKey(i.key); })}>{t.dismiss}</button>
                {i.type === 'reconciliation' && i.employeeId && (
                  <button className={btn} onClick={() => run(() => muteReconciliation.mutateAsync(i.employeeId as string))}>{t.mute}</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {muted.length > 0 && (
        <section className="text-sm text-gray-600 dark:text-gray-300">
          <h3 className="font-medium">{t.mutedTitle}</h3>
          <div className="mt-1 space-y-1">
            {muted.map((m) => (
              <div key={m.employeeId} className="flex items-center gap-2">
                <span>{m.name}</span>
                <button className={btn} onClick={() => run(() => unmuteReconciliation.mutateAsync(m.employeeId))}>{t.unmute}</button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
