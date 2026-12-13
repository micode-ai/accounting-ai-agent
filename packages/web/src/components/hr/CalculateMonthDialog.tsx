'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { previewPayrollMonth } from '@/lib/api/hr';
import { useHrMutations } from '@/hooks/useHr';
import type { MonthPreview } from '@/types/hr.types';
import { useHrT, fill, errorText } from './i18n';
import { formatPln } from './money';

interface Props {
  period: string;
  onClose: () => void;
}

type Edit = { checked: boolean; bonuses: number; deductions: number };

/** Preview of the month for every monthly contract; saves the ticked rows all or nothing. */
export function CalculateMonthDialog({ period, onClose }: Props) {
  const { t, locale } = useHrT();
  const { saveBatch } = useHrMutations();
  const [preview, setPreview] = useState<MonthPreview | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setPreview(null);
    try {
      const p = await previewPayrollMonth(period);
      setPreview(p);
      // Keep what the admin typed for rows that are still unsaved (e.g. after a 409 and "Calculate again").
      setEdits((prev) => Object.fromEntries(p.rows.map((r) => [r.contractId, prev[r.contractId] ?? { checked: true, bonuses: 0, deductions: 0 }])));
    } catch (e) {
      setError(errorText(t, e));
    }
  }, [period, t]);

  useEffect(() => { void load(); }, [load]);

  const chosen = (preview?.rows ?? []).filter((r) => edits[r.contractId]?.checked);
  const set = (id: string, patch: Partial<Edit>) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...patch } }));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveBatch.mutateAsync({
        period,
        rows: chosen.map((r) => ({ contractId: r.contractId, bonuses: edits[r.contractId].bonuses, deductions: edits[r.contractId].deductions })),
      });
      onClose();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const input = 'w-24 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-right';

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-4xl max-h-[90vh] overflow-auto rounded-lg bg-white dark:bg-gray-800 p-6 shadow-xl space-y-4">
        <h2 className="text-lg font-semibold">{fill(t.calc.title, { period })}</h2>

        {!preview && !error && <p className="text-sm text-gray-500">{t.loading}</p>}
        {preview && preview.rows.length === 0 && <p className="text-sm text-gray-600">{t.calc.nothing}</p>}

        {preview && preview.rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500">
                  <th className="py-2 pr-2" />
                  <th className="py-2 pr-4">{t.col.employee}</th>
                  <th className="py-2 pr-4">{t.col.type}</th>
                  <th className="py-2 pr-4 text-right">{t.calc.bonuses}</th>
                  <th className="py-2 pr-4 text-right">{t.calc.deductions}</th>
                  <th className="py-2 pr-4 text-right">{t.col.gross}</th>
                  <th className="py-2 pr-4 text-right">{t.col.net}</th>
                  <th className="py-2 text-right">{t.col.employerCost}</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.contractId} className="border-t border-gray-100 dark:border-gray-700">
                    <td className="py-2 pr-2">
                      <input type="checkbox" aria-label={r.employeeName} checked={!!edits[r.contractId]?.checked}
                        onChange={(e) => set(r.contractId, { checked: e.target.checked })} />
                    </td>
                    <td className="py-2 pr-4">{r.employeeName}</td>
                    <td className="py-2 pr-4">{t.contractTypes[r.contractType]}</td>
                    <td className="py-2 pr-4 text-right">
                      <input type="number" min={0} step="0.01" className={input} aria-label={`${t.calc.bonuses} ${r.employeeName}`}
                        value={edits[r.contractId]?.bonuses ?? 0} onChange={(e) => set(r.contractId, { bonuses: Math.max(0, Number(e.target.value) || 0) })} />
                    </td>
                    <td className="py-2 pr-4 text-right">
                      <input type="number" min={0} step="0.01" className={input} aria-label={`${t.calc.deductions} ${r.employeeName}`}
                        value={edits[r.contractId]?.deductions ?? 0} onChange={(e) => set(r.contractId, { deductions: Math.max(0, Number(e.target.value) || 0) })} />
                    </td>
                    {edits[r.contractId]?.bonuses || edits[r.contractId]?.deductions ? (
                      <td colSpan={3} className="py-2 text-right italic text-gray-500">{t.calc.recalculatedOnSave}</td>
                    ) : (
                      <>
                        <td className="py-2 pr-4 text-right">{formatPln(r.calculation.gross, locale)}</td>
                        <td className="py-2 pr-4 text-right">{formatPln(r.calculation.net, locale)}</td>
                        <td className="py-2 text-right">{formatPln(r.calculation.totalEmployerCost, locale)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {preview && preview.skipped.length > 0 && (
          <div className="text-sm">
            <h3 className="font-medium text-gray-700 dark:text-gray-200">{t.calc.skipped}</h3>
            <ul className="list-disc pl-5 text-gray-600 dark:text-gray-300">
              {preview.skipped.map((s) => (
                <li key={`${s.employeeId}-${s.contractId}`}>{s.employeeName}: {t.calc[`reason_${s.reason}` as const]}</li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <div className="rounded bg-red-50 dark:bg-red-900/30 p-3 text-sm text-red-700 dark:text-red-200 flex items-center justify-between gap-3">
            <span>{error}</span>
            <button className="underline" onClick={() => void load()}>{t.calc.recalculate}</button>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button className="px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600" onClick={onClose}>{t.cancel}</button>
          {preview && preview.rows.length > 0 && (
            <button className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50" disabled={busy || chosen.length === 0}
              onClick={() => void save()}>
              {fill(t.calc.save, { count: chosen.length })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
