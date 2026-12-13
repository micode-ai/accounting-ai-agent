'use client';

import React, { useState } from 'react';
import { useContracts, useEmployees, useHrMutations } from '@/hooks/useHr';
import type { ContractStatus, HrContract } from '@/types/hr.types';
import { useHrT, errorText } from './i18n';
import { formatPln } from './money';
import { formatDate } from './payroll-cells';
import { ContractForm } from './ContractForm';
import { ShownOf } from './ShownOf';

const STATUSES: ContractStatus[] = ['draft', 'active', 'terminated', 'expired'];

/** Contracts with filters, the add/edit form and termination. */
export function ContractsTab() {
  const { t, locale } = useHrT();
  const [employeeId, setEmployeeId] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState<HrContract | 'new' | null>(null);
  const [terminating, setTerminating] = useState<string | null>(null);
  const [endDate, setEndDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading } = useContracts({ employeeId: employeeId || undefined, status: status || undefined, limit: 100 });
  const employees = useEmployees({ includeDeleted: true, limit: 100 }).data?.data ?? [];
  const { terminateContract } = useHrMutations();
  const rows = data?.data ?? [];

  const terminate = async (id: string) => {
    setError(null);
    try {
      await terminateContract.mutateAsync({ id, endDate });
      setTerminating(null);
      setEndDate('');
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  const select = 'rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-sm';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select className={select} aria-label={t.contracts.allEmployees} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
          <option value="">{t.contracts.allEmployees}</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
        </select>
        <select className={select} aria-label={t.contracts.allStatuses} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t.contracts.allStatuses}</option>
          {STATUSES.map((s) => <option key={s} value={s}>{t.statuses[s]}</option>)}
        </select>
        <button className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white" onClick={() => setEditing('new')}>{t.contracts.add}</button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <ShownOf shown={rows.length} total={data?.total ?? 0} />
      {editing && <ContractForm contract={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}

      {isLoading ? <p className="text-sm text-gray-500">{t.loading}</p> : rows.length === 0 ? (
        <p className="rounded-lg bg-white dark:bg-gray-800 p-6 text-gray-600 shadow-sm">{t.contracts.empty}</p>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-700 rounded-lg bg-white dark:bg-gray-800 shadow-sm">
          {rows.map((c) => (
            <li key={c.id} className="p-3 text-sm space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium">
                    {c.employee ? `${c.employee.firstName} ${c.employee.lastName}` : ''} · {t.contractTypes[c.type]}
                    {c.source === 'wfirma' && <span className="ml-2 rounded bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 text-xs">{t.wfirma}</span>}
                  </div>
                  <div className="text-gray-500">
                    {[c.externalNumber, `${formatDate(c.startDate)} – ${formatDate(c.endDate)}`, formatPln(c.baseSalaryGross, locale), t.statuses[c.status]]
                      .filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button className="text-blue-600 hover:underline" onClick={() => setEditing(c)}>{t.edit}</button>
                  {c.source !== 'wfirma' && c.status === 'active' && (
                    <button className="text-gray-500 hover:text-red-600" onClick={() => setTerminating(c.id)}>{t.contracts.terminate}</button>
                  )}
                </div>
              </div>
              {terminating === c.id && (
                <div className="flex items-center gap-2">
                  <label className="text-gray-600" htmlFor={`end-${c.id}`}>{t.contracts.endDate}</label>
                  <input id={`end-${c.id}`} type="date" className={select} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                  <button className="px-3 py-1 rounded-md bg-blue-600 text-white disabled:opacity-50" disabled={!endDate}
                    onClick={() => void terminate(c.id)}>{t.save}</button>
                  <button className="px-3 py-1 rounded-md border border-gray-300" onClick={() => setTerminating(null)}>{t.cancel}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
