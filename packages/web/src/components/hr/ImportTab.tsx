'use client';

import React, { useState } from 'react';
import { useHrImports, useHrMutations } from '@/hooks/useHr';
import type { HrImportResult, HrImportSummary } from '@/types/hr.types';
import { useHrT, fill, errorText } from './i18n';
import { HeldRowsResolver } from './HeldRowsResolver';

/** Upload of wFirma HR files, recent imports and the rows waiting for the admin. */
export function ImportTab() {
  const { t, locale } = useHrT();
  const { data: imports, isLoading } = useHrImports();
  const { uploadImport } = useHrMutations();
  const [result, setResult] = useState<HrImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const counts = (s: HrImportSummary) =>
    fill(t.import.result, { created: s.created + s.cardsCreated, updated: s.updated, unchanged: s.unchanged, held: s.held });

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      setResult(await uploadImport.mutateAsync({ file, locale }));
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setBusy(false);
    }
  };

  const waiting = (imports ?? []).filter((i) => i.status === 'needs_confirmation' && i.pending.length > 0);

  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-white dark:bg-gray-800 p-4 shadow-sm space-y-2">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm text-white">
          {t.import.upload}
          <input type="file" className="sr-only" aria-label={t.import.upload} accept=".xlsx,.xls,.csv" disabled={busy} onChange={(e) => void onFile(e)} />
        </label>
        <p className="text-sm text-gray-500">{t.import.hint}</p>
        {busy && <p className="text-sm text-gray-500">{t.loading}</p>}
        {result && <p className="text-sm text-green-700 dark:text-green-300">{counts(result.summary)}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>

      {waiting.map((item) => <HeldRowsResolver key={item.id} item={item} onResult={setResult} />)}

      <section aria-label={t.import.history} className="space-y-2">
        <h3 className="text-sm font-medium text-gray-600 dark:text-gray-300">{t.import.history}</h3>
        {isLoading ? <p className="text-sm text-gray-500">{t.loading}</p> : !imports?.length ? (
          <p className="text-sm text-gray-500">{t.import.noImports}</p>
        ) : (
          <ul className="divide-y divide-gray-100 dark:divide-gray-700 rounded-lg bg-white dark:bg-gray-800 shadow-sm">
            {imports.map((i) => (
              <li key={i.id} className="p-3 text-sm">
                <div className="font-medium">{i.createdAt.slice(0, 10)} · {t.importKinds[i.kind]} · {t.importStatuses[i.status]}</div>
                <div className="text-gray-500">{[i.fileName, counts(i.summary)].filter(Boolean).join(' · ')}</div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
