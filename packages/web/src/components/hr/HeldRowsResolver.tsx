'use client';

import React, { useState } from 'react';
import { useHrMutations } from '@/hooks/useHr';
import type { HrImportItem, HrImportResult } from '@/types/hr.types';
import { useHrT, errorText } from './i18n';

interface Props {
  item: HrImportItem;
  onResult: (r: HrImportResult) => void;
}

/** Rows the import held back: an ambiguous name offers only its candidates; any row can become a new person or be skipped. */
export function HeldRowsResolver({ item, onResult }: Props) {
  const { t } = useHrT();
  const { confirmImport } = useHrMutations();
  const [choice, setChoice] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    setError(null);
    const entries = Object.entries(choice).filter(([, v]) => v);
    const payload = {
      assign: entries.filter(([, v]) => v.startsWith('assign:')).map(([i, v]) => ({ index: Number(i), employeeId: v.slice(7) })),
      create: entries.filter(([, v]) => v === 'create').map(([i]) => Number(i)),
      skip: entries.filter(([, v]) => v === 'skip').map(([i]) => Number(i)),
    };
    try {
      onResult(await confirmImport.mutateAsync({ id: item.id, payload }));
      setChoice({});
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  const select = 'rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-sm';

  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-4 space-y-3">
      <h3 className="text-sm font-medium">{t.import.held} · {item.fileName ?? t.importKinds[item.kind]}</h3>
      {item.pending.map((p) => (
        <div key={p.index} role="group" aria-label={p.name} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{p.name}</span>
          <span className="text-gray-500">({t.import[`reason_${p.reason}` as const]})</span>
          <select className={select} aria-label={`${t.import.thisIs} ${p.name}`} value={choice[p.index] ?? ''}
            onChange={(e) => setChoice((c) => ({ ...c, [p.index]: e.target.value }))}>
            <option value="">{t.import.thisIs}</option>
            {(p.candidates ?? []).map((c) => <option key={c.employeeId} value={`assign:${c.employeeId}`}>{c.name}</option>)}
            <option value="create">{t.import.create}</option>
            <option value="skip">{t.import.skip}</option>
          </select>
        </div>
      ))}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50"
        disabled={!Object.values(choice).some(Boolean)} onClick={() => void apply()}>{t.import.apply}</button>
    </div>
  );
}
