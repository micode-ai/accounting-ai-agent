'use client';

import React, { useState } from 'react';
import { useAbsences, useEmployees, useHrMutations, useVacationBalance } from '@/hooks/useHr';
import type { HrAbsence } from '@/types/hr.types';
import { useHrT, fill, errorText } from './i18n';
import { formatDate } from './payroll-cells';
import { AbsenceForm } from './AbsenceForm';
import { ShownOf } from './ShownOf';

/** Absences for a year, the add/edit form and the selected employee's vacation balance. */
export function AbsencesTab() {
  const { t } = useHrT();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [employeeId, setEmployeeId] = useState('');
  const [editing, setEditing] = useState<HrAbsence | 'new' | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading } = useAbsences({ employeeId: employeeId || undefined, year, limit: 100 });
  const employees = useEmployees({ includeDeleted: true, limit: 100 }).data?.data ?? [];
  const vacation = useVacationBalance(employeeId || null, year).data;
  const { deleteAbsence } = useHrMutations();
  const rows = data?.data ?? [];

  const remove = async (id: string) => {
    setConfirmId(null);
    setError(null);
    try { await deleteAbsence.mutateAsync(id); } catch (e) { setError(errorText(t, e)); }
  };

  const select = 'rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-sm';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select className={select} aria-label={t.contracts.allEmployees} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
          <option value="">{t.contracts.allEmployees}</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
        </select>
        <select className={select} aria-label={t.year} value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[1, 0, -1, -2].map((d) => <option key={d} value={thisYear + d}>{thisYear + d}</option>)}
        </select>
        <button className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white" onClick={() => setEditing('new')}>{t.absences.add}</button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {vacation && (
        <div className="rounded-lg bg-white dark:bg-gray-800 p-4 shadow-sm">
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-200">{t.vacation.title} {year}</h3>
          <p className="text-lg font-semibold">{fill(t.vacation.remaining, { remaining: vacation.remaining })}</p>
          <p className="text-sm text-gray-500">{fill(t.vacation.ofDays, { total: vacation.totalEntitlement, used: vacation.usedDays })}</p>
        </div>
      )}

      <ShownOf shown={rows.length} total={data?.total ?? 0} />
      {editing && <AbsenceForm absence={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}

      {isLoading ? <p className="text-sm text-gray-500">{t.loading}</p> : rows.length === 0 ? (
        <p className="rounded-lg bg-white dark:bg-gray-800 p-6 text-gray-600 shadow-sm">{t.absences.empty}</p>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-700 rounded-lg bg-white dark:bg-gray-800 shadow-sm">
          {rows.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div>
                <div className="font-medium">{a.employee ? `${a.employee.firstName} ${a.employee.lastName}` : ''} · {t.absenceTypes[a.type]}</div>
                <div className="text-gray-500">{formatDate(a.startDate)} – {formatDate(a.endDate)} · {a.businessDays} {t.col.days.toLowerCase()}</div>
              </div>
              <div className="flex gap-2">
                <button className="text-blue-600 hover:underline" onClick={() => setEditing(a)}>{t.edit}</button>
                {confirmId === a.id ? (
                  <button className="text-red-600 hover:underline" onClick={() => void remove(a.id)}>{t.confirmDelete}</button>
                ) : (
                  <button className="text-gray-500 hover:text-red-600" onClick={() => setConfirmId(a.id)}>{t.delete}</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
