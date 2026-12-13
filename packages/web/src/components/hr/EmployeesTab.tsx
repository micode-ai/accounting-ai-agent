'use client';

import React, { useState } from 'react';
import { useEmployees, useHrMutations } from '@/hooks/useHr';
import { downloadEmployeesCsv } from '@/lib/api/hr';
import type { HrEmployee } from '@/types/hr.types';
import { useHrT, errorText } from './i18n';
import { EmployeeForm } from './EmployeeForm';
import { ShownOf } from './ShownOf';

const maskPesel = (p: string | null) => (p ? `${'•'.repeat(Math.max(0, p.length - 4))}${p.slice(-4)}` : '');

/** Employees of the organization (or JDG): list, form, member link, CSV for wFirma. */
export function EmployeesTab({ role }: { role?: string }) {
  const { t } = useHrT();
  const { data, isLoading } = useEmployees({ includeDeleted: true, limit: 100 });
  const { deleteEmployee } = useHrMutations();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<HrEmployee | 'new' | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canLink = role !== 'personal';

  const q = search.trim().toLowerCase();
  const all = (data?.data ?? []).filter((e) => !q || `${e.firstName} ${e.lastName} ${e.email ?? ''}`.toLowerCase().includes(q));
  const current = all.filter((e) => !e.deletedAt).sort((a, b) => a.lastName.localeCompare(b.lastName));
  const former = all.filter((e) => e.deletedAt);

  const exportCsv = async () => {
    setError(null);
    try {
      const blob = await downloadEmployeesCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'pracownicy-wfirma.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  const remove = async (id: string) => {
    setConfirmId(null);
    setError(null);
    try { await deleteEmployee.mutateAsync(id); } catch (e) { setError(errorText(t, e)); }
  };

  const btn = 'px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-sm"
          placeholder={t.search} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className={`${btn} bg-blue-600 text-white border-blue-600 hover:bg-blue-700`} onClick={() => setEditing('new')}>{t.employees.add}</button>
        <button className={btn} onClick={() => void exportCsv()}>{t.employees.exportCsv}</button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <ShownOf shown={data?.data.length ?? 0} total={data?.total ?? 0} />

      {editing && (
        <EmployeeForm employee={editing === 'new' ? null : editing} canLink={canLink} onDone={() => setEditing(null)} />
      )}

      {isLoading ? <p className="text-sm text-gray-500">{t.loading}</p> : current.length === 0 ? (
        <p className="rounded-lg bg-white dark:bg-gray-800 p-6 text-gray-600 shadow-sm">{t.employees.empty}</p>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-700 rounded-lg bg-white dark:bg-gray-800 shadow-sm">
          {current.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div>
                <div className="font-medium">{e.firstName} {e.lastName}
                  {e.externalSource === 'wfirma' && <span className="ml-2 rounded bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 text-xs">{t.wfirma}</span>}
                </div>
                <div className="text-gray-500">{[maskPesel(e.pesel), e.email].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="flex gap-2">
                <button className="text-blue-600 hover:underline" onClick={() => setEditing(e)}>{t.edit}</button>
                {confirmId === e.id ? (
                  <button className="text-red-600 hover:underline" onClick={() => void remove(e.id)}>{t.confirmDelete}</button>
                ) : (
                  <button className="text-gray-500 hover:text-red-600" onClick={() => setConfirmId(e.id)}>{t.delete}</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {former.length > 0 && (
        <section aria-label={t.employees.former} className="space-y-2">
          <h3 className="text-sm font-medium text-gray-600 dark:text-gray-300">{t.employees.former}</h3>
          <ul className="rounded-lg bg-white dark:bg-gray-800 shadow-sm divide-y divide-gray-100 dark:divide-gray-700">
            {former.map((e) => (
              <li key={e.id} className="p-3 text-sm text-gray-500">{e.firstName} {e.lastName}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
