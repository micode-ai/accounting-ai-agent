'use client';

import React, { useState } from 'react';
import { useEmployees, useHrMutations } from '@/hooks/useHr';
import type { ContractType, HrContract } from '@/types/hr.types';
import { useHrT, errorText } from './i18n';

const TYPES: ContractType[] = ['employment', 'mandate_contract', 'work_contract', 'board_resolution', 'dividend'];

interface Props {
  contract: HrContract | null;
  onDone: () => void;
}

/** Add or edit a contract; a wFirma contract only exposes PIT-2 and notes (the server enforces the same). */
export function ContractForm({ contract, onDone }: Props) {
  const { t } = useHrT();
  const employees = useEmployees({ limit: 100 }).data?.data.filter((e) => !e.deletedAt) ?? [];
  const { createContract, updateContract } = useHrMutations();
  const wfirma = contract?.source === 'wfirma';
  const [employeeId, setEmployeeId] = useState(contract?.employeeId ?? '');
  const [type, setType] = useState<ContractType>(contract?.type ?? 'employment');
  const [startDate, setStartDate] = useState(contract?.startDate?.slice(0, 10) ?? '');
  const [endDate, setEndDate] = useState(contract?.endDate?.slice(0, 10) ?? '');
  const [salary, setSalary] = useState(contract?.baseSalaryGross != null ? String(contract.baseSalaryGross) : '');
  const [pit2, setPit2] = useState(contract?.pit2Filed ?? true);
  const [notes, setNotes] = useState(contract?.notes ?? '');
  const [cost, setCost] = useState(contract?.costDeductionRate != null ? String(Number(contract.costDeductionRate)) : '');
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (wfirma && contract) {
        await updateContract.mutateAsync({ id: contract.id, data: { pit2Filed: pit2, notes: notes || null } });
      } else {
        const data = {
          employeeId, type, startDate,
          // On edit an emptied date or note clears it; on create it is left out.
          ...(endDate ? { endDate } : contract ? { endDate: null } : {}),
          baseSalaryGross: Number(salary), pit2Filed: pit2,
          ...(notes ? { notes } : contract ? { notes: null } : {}),
          ...(cost ? { costDeductionRate: Number(cost) } : contract ? { costDeductionRate: null } : {}),
        };
        if (contract) await updateContract.mutateAsync({ id: contract.id, data });
        else await createContract.mutateAsync({ ...data, status: 'active' });
      }
      onDone();
    } catch (err) {
      setError(errorText(t, err));
    }
  };

  const input = 'w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-sm';
  const valid = wfirma || (employeeId && startDate && Number(salary) > 0);

  return (
    <form aria-label={t.contracts.add} onSubmit={(e) => void save(e)} className="rounded-lg bg-white dark:bg-gray-800 p-4 shadow-sm space-y-3">
      {wfirma && <p className="text-sm text-gray-600 dark:text-gray-300">{t.contracts.wfirmaReadOnly}</p>}
      {!wfirma && (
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
            <select className={input} aria-label={t.col.type} value={type} onChange={(e) => setType(e.target.value as ContractType)}>
              {TYPES.map((ct) => <option key={ct} value={ct}>{t.contractTypes[ct]}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-gray-600 dark:text-gray-300">{t.col.from}</span>
            <input type="date" className={input} aria-label={t.col.from} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </label>
          <label className="text-sm">
            <span className="block text-gray-600 dark:text-gray-300">{t.col.to}</span>
            <input type="date" className={input} aria-label={t.col.to} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </label>
          <label className="text-sm">
            <span className="block text-gray-600 dark:text-gray-300">{t.contracts.baseSalary}</span>
            <input type="number" min={0} step="0.01" className={input} aria-label={t.contracts.baseSalary} value={salary}
              onChange={(e) => setSalary(e.target.value)} />
          </label>
          {(type === 'mandate_contract' || type === 'work_contract') && (
            <label className="text-sm">
              <span className="block text-gray-600 dark:text-gray-300">{t.contracts.costDeduction}</span>
              <select className={input} aria-label={t.contracts.costDeduction} value={cost} onChange={(e) => setCost(e.target.value)}>
                <option value="">{t.contracts.costDefault}</option>
                <option value="20">{t.contracts.cost20}</option>
                <option value="50">{t.contracts.cost50}</option>
              </select>
            </label>
          )}
        </div>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" aria-label={t.contracts.pit2} checked={pit2} onChange={(e) => setPit2(e.target.checked)} />
        {t.contracts.pit2}
      </label>
      <label className="block text-sm">
        <span className="block text-gray-600 dark:text-gray-300">{t.contracts.notes}</span>
        <textarea className={input} aria-label={t.contracts.notes} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600" onClick={onDone}>{t.cancel}</button>
        <button type="submit" className="px-3 py-2 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50" disabled={!valid}>{t.save}</button>
      </div>
    </form>
  );
}
