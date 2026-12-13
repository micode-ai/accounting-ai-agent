'use client';

import React, { useState } from 'react';
import { useEmployees, useHrMutations } from '@/hooks/useHr';
import type { AbsenceType, HrAbsence } from '@/types/hr.types';
import { useHrT, errorText } from './i18n';

const TYPES: AbsenceType[] = ['vacation', 'sick_leave', 'maternity', 'unpaid', 'other'];

/** Mon–Fri days between two ISO dates, inclusive (public holidays are left to the admin to subtract). */
export function weekdaysBetween(from: string, to: string): number {
  if (!from || !to || to < from) return 0;
  let n = 0;
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}

interface Props {
  absence: HrAbsence | null;
  onDone: () => void;
}

/** Add or edit an absence; business days default to the weekdays in the range and can be corrected. */
export function AbsenceForm({ absence, onDone }: Props) {
  const { t } = useHrT();
  const employees = useEmployees({ limit: 100 }).data?.data.filter((e) => !e.deletedAt) ?? [];
  const { createAbsence, updateAbsence } = useHrMutations();
  const [employeeId, setEmployeeId] = useState(absence?.employeeId ?? '');
  const [type, setType] = useState<AbsenceType>(absence?.type ?? 'vacation');
  const [startDate, setStartDate] = useState(absence?.startDate?.slice(0, 10) ?? '');
  const [endDate, setEndDate] = useState(absence?.endDate?.slice(0, 10) ?? '');
  const [days, setDays] = useState<string>(absence ? String(absence.businessDays) : '');
  const [notes, setNotes] = useState(absence?.notes ?? '');
  const [error, setError] = useState<string | null>(null);

  const setRange = (from: string, to: string) => {
    setStartDate(from);
    setEndDate(to);
    const n = weekdaysBetween(from, to);
    if (n > 0) setDays(String(n));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const data = { employeeId, type, startDate, endDate, businessDays: Number(days), ...(notes ? { notes } : {}) };
    try {
      if (absence) await updateAbsence.mutateAsync({ id: absence.id, data });
      else await createAbsence.mutateAsync(data);
      onDone();
    } catch (err) {
      setError(errorText(t, err));
    }
  };

  const input = 'w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-sm';
  const valid = employeeId && startDate && endDate && endDate >= startDate && Number(days) > 0;

  return (
    <form aria-label={t.absences.add} onSubmit={(e) => void save(e)} className="rounded-lg bg-white dark:bg-gray-800 p-4 shadow-sm space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.col.employee}</span>
          <select className={input} aria-label={t.col.employee} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="" />
            {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.col.type}</span>
          <select className={input} aria-label={t.col.type} value={type} onChange={(e) => setType(e.target.value as AbsenceType)}>
            {TYPES.map((a) => <option key={a} value={a}>{t.absenceTypes[a]}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.col.from}</span>
          <input type="date" className={input} aria-label={t.col.from} value={startDate} onChange={(e) => setRange(e.target.value, endDate)} />
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.col.to}</span>
          <input type="date" className={input} aria-label={t.col.to} value={endDate} onChange={(e) => setRange(startDate, e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.col.days}</span>
          <input type="number" min={1} className={input} aria-label={t.col.days} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.absences.notes}</span>
          <input className={input} aria-label={t.absences.notes} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600" onClick={onDone}>{t.cancel}</button>
        <button type="submit" className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50" disabled={!valid}>{t.save}</button>
      </div>
    </form>
  );
}
