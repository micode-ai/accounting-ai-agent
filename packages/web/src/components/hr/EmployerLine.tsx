'use client';

import React, { useState } from 'react';
import { useEmployer, useHrMutations } from '@/hooks/useHr';
import { useHrT, errorText, fill } from './i18n';

const formatNip = (n: string) => `${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6, 8)}-${n.slice(8, 10)}`;

/** "Employer: <name>, NIP …" above the payroll; an org admin can set the NIP printed on payslips. */
export function EmployerLine() {
  const { t } = useHrT();
  const employer = useEmployer(true).data;
  const { updateEmployerNip } = useHrMutations();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!employer) return null;

  const save = async () => {
    setError(null);
    try {
      await updateEmployerNip.mutateAsync(value.trim() === '' ? null : value);
      setEditing(false);
    } catch (e) {
      setError(errorText(t, e));
    }
  };
  const btn = 'px-2 py-1 text-xs rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700';

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
      <span>
        {fill(t.payslip.employer, { name: employer.name })}
        {employer.nip && <>, {t.payslip.nip} {formatNip(employer.nip)}</>}
      </span>
      {editing ? (
        <>
          <label className="sr-only" htmlFor="hr-employer-nip">{t.payslip.nip}</label>
          <input id="hr-employer-nip" value={value} onChange={(e) => setValue(e.target.value)} inputMode="numeric" maxLength={20}
            className="w-36 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-sm" />
          <button className={btn} onClick={() => void save()}>{t.save}</button>
          <button className={btn} onClick={() => { setEditing(false); setError(null); }}>{t.cancel}</button>
        </>
      ) : employer.editable && (
        <button className={btn} onClick={() => { setValue(employer.nip ? formatNip(employer.nip) : ''); setEditing(true); }}>{t.payslip.change}</button>
      )}
      {!employer.nip && !editing && (
        <span className="text-amber-700 dark:text-amber-300">
          {employer.nipInvalid ? t.payslip.nipInvalidKsef : employer.editable ? t.payslip.nipMissing : t.payslip.nipMissingPersonal}
        </span>
      )}
      {error && <span className="text-red-600">{error}</span>}
    </div>
  );
}
