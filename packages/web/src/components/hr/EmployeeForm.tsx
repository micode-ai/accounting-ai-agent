'use client';

import React, { useEffect, useState } from 'react';
import { fetchLinkSuggestion } from '@/lib/api/hr';
import { useHrMutations } from '@/hooks/useHr';
import type { HrEmployee } from '@/types/hr.types';
import { useHrT, fill, errorText } from './i18n';

interface Props {
  employee: HrEmployee | null;
  canLink: boolean;
  onDone: () => void;
}

const FIELDS = ['firstName', 'lastName', 'pesel', 'email', 'phone', 'street', 'zip', 'city', 'bankAccount', 'taxOffice'] as const;

/** Add or edit an employee; in an organization, link the card to a member by email. */
export function EmployeeForm({ employee, canLink, onDone }: Props) {
  const { t } = useHrT();
  const { createEmployee, updateEmployee } = useHrMutations();
  const [form, setForm] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map((f) => [f, (employee?.[f] as string | null) ?? ''])));
  const [hiredAt, setHiredAt] = useState(employee?.hiredAt?.slice(0, 10) ?? '');
  const [vacation, setVacation] = useState<string>(employee?.vacationEntitlementDays ? String(employee.vacationEntitlementDays) : '');
  const [linkEmail, setLinkEmail] = useState('');
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [linked, setLinked] = useState<string | null | undefined>(undefined); // undefined = unchanged in this form
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!employee || !canLink) return;
    fetchLinkSuggestion(employee.id).then((r) => setSuggestion(r.suggestion?.email ?? null)).catch(() => setSuggestion(null));
  }, [employee, canLink]);

  const save = async () => {
    setError(null);
    const data: Partial<HrEmployee> = {
      // On edit an emptied input clears the field (null); on create it is simply left out.
      ...Object.fromEntries(FIELDS.map((f) => [f, form[f].trim() || (employee ? null : undefined)])),
      ...(hiredAt ? { hiredAt } : employee ? { hiredAt: null } : {}),
      vacationEntitlementDays: vacation ? (Number(vacation) as 20 | 26) : null,
    };
    try {
      if (employee) await updateEmployee.mutateAsync({ id: employee.id, data });
      else await createEmployee.mutateAsync(data);
      onDone();
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  const link = async (email: string | null) => {
    if (!employee) return;
    setError(null);
    try {
      await updateEmployee.mutateAsync({ id: employee.id, data: { linkedUserEmail: email } });
      setLinked(email);
      setLinkEmail('');
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  const input = 'w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-sm';

  return (
    <div className="rounded-lg bg-white dark:bg-gray-800 p-4 shadow-sm space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {FIELDS.map((f) => (
          <label key={f} className="text-sm">
            <span className="block text-gray-600 dark:text-gray-300">{t.employees[f]}</span>
            <input className={input} aria-label={t.employees[f]} value={form[f]}
              onChange={(e) => setForm((s) => ({ ...s, [f]: e.target.value }))} />
          </label>
        ))}
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.employees.hiredAt}</span>
          <input type="date" className={input} aria-label={t.employees.hiredAt} value={hiredAt} onChange={(e) => setHiredAt(e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block text-gray-600 dark:text-gray-300">{t.employees.vacationEntitlement}</span>
          <select className={input} aria-label={t.employees.vacationEntitlement} value={vacation} onChange={(e) => setVacation(e.target.value)}>
            <option value="">{t.employees.days26}</option>
            <option value="20">{t.employees.days20}</option>
            <option value="26">{t.employees.days26}</option>
          </select>
        </label>
      </div>

      {employee && canLink && (
        <div className="border-t border-gray-100 dark:border-gray-700 pt-3 space-y-2 text-sm">
          {linked && <p className="text-green-700 dark:text-green-300">{fill(t.employees.linkedTo, { email: linked })}</p>}
          {(linked ?? (linked === undefined && employee.linkedUserId)) && (
            <button className="text-gray-600 underline" onClick={() => void link(null)}>{t.employees.unlink}</button>
          )}
          {suggestion && (
            <button className="block text-blue-600 hover:underline" onClick={() => setLinkEmail(suggestion)}>
              {fill(t.employees.suggestion, { email: suggestion })}
            </button>
          )}
          <div className="flex gap-2">
            <input className={input} type="email" aria-label={t.employees.linkEmail} placeholder={t.employees.linkEmail}
              value={linkEmail} onChange={(e) => setLinkEmail(e.target.value)} />
            <button className="px-3 py-1 rounded-md border border-gray-300 dark:border-gray-600 whitespace-nowrap" disabled={!linkEmail.trim()}
              onClick={() => void link(linkEmail.trim())}>
              {t.employees.link}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button className="px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600" onClick={onDone}>{t.cancel}</button>
        <button className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50"
          disabled={!form.firstName.trim() || !form.lastName.trim()} onClick={() => void save()}>{t.save}</button>
      </div>
    </div>
  );
}
