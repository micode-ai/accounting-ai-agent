'use client';

import React, { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useEmployees, useHrChecks, useHrMutations, usePayroll } from '@/hooks/useHr';
import type { HrPayrollRow } from '@/types/hr.types';
import { useHrT, errorText, fill } from './i18n';
import { formatPln, num, round2 } from './money';
import { employeeZus, incomeTax, formatDate, sumOrMissing } from './payroll-cells';
import { CalculateMonthDialog } from './CalculateMonthDialog';
import { EmployerLine } from './EmployerLine';
import { PdfButton, payslipFileName, pdfErrorText } from './PdfButton';
import { API_ENDPOINTS } from '@/lib/api/endpoints';

interface Props {
  onNavigate: (tab: string, period?: string) => void;
  linkedEmployeeId?: string | null;
  role?: string;
}

/** The local calendar month (UTC would still say last month in the first hour of a month in Poland). */
const currentPeriod = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const sum = (rows: HrPayrollRow[], f: (r: HrPayrollRow) => unknown) =>
  round2(rows.reduce((s, r) => s + (num(f(r) as string) ?? 0), 0));

/** The month's payroll for the whole organization: close the month, mark payouts, calculate. */
export function PayrollTab({ onNavigate, linkedEmployeeId, role }: Props) {
  const { t, locale } = useHrT();
  const params = useSearchParams();
  const [period, setPeriod] = useState(() => {
    const p = params?.get('period');
    return p && /^\d{4}-(0[1-9]|1[0-2])$/.test(p) ? p : currentPeriod();
  });
  const monthChecks = (useHrChecks(true).data?.items ?? []).filter((i) => i.period === period).length;
  const [calcOpen, setCalcOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading } = usePayroll({ period, limit: 500, scope: 'hr' });
  const employees = useEmployees({ limit: 1 }).data;
  const { markPaid, deletePayroll } = useHrMutations();
  const rows = [...(data?.data ?? [])].sort((a, b) => a.employee.lastName.localeCompare(b.employee.lastName));
  const money = (v: unknown) => formatPln(v as string, locale, t.notInFile);
  /** The whole-month file and the employer NIP: org admin or the owner of personal records. */
  const canManage = role === 'admin' || role === 'personal';

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); } catch (e) { setError(errorText(t, e)); }
  };
  const btn = 'px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-gray-600 dark:text-gray-300" htmlFor="hr-period">{t.month}</label>
        <input id="hr-period" type="month" value={period} onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            setPeriod(v);
            onNavigate('payroll', v); // keep ?period= in step, so a reload stays on this month
          }}
          className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-sm" />
        <button className={`${btn} bg-blue-600 text-white border-blue-600 hover:bg-blue-700`} onClick={() => setCalcOpen(true)}>{t.payroll.calculateMonth}</button>
        <button className={btn} onClick={() => onNavigate('import')}>{t.payroll.uploadWfirma}</button>
        {canManage && (
          <PdfButton path={API_ENDPOINTS.HR.PAYSLIPS_MONTH(period)} fileName={`paski-${period}.pdf`} label={t.payslip.month}
            className={`${btn} disabled:opacity-50`} disabled={rows.length === 0} onError={(e) => setError(pdfErrorText(t, e))} />
        )}
      </div>

      {canManage && <EmployerLine />}

      {monthChecks > 0 && (
        <button onClick={() => onNavigate('checks')}
          className="w-full rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200">
          {fill(t.checks.banner, { n: monthChecks })}
        </button>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      {isLoading ? (
        <p className="text-sm text-gray-500">{t.loading}</p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg bg-white dark:bg-gray-800 p-6 text-gray-600 dark:text-gray-300 shadow-sm">
          {employees && employees.total === 0 ? t.payroll.emptyAdmin : t.payroll.emptyMonth}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg bg-white dark:bg-gray-800 shadow-sm">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 dark:text-gray-400">
                <th className="p-3">{t.col.employee}</th>
                <th className="p-3 text-right">{t.col.gross}</th>
                <th className="p-3 text-right">{t.col.net}</th>
                <th className="p-3 text-right">{t.col.tax}</th>
                <th className="p-3 text-right">{t.col.zus}</th>
                <th className="p-3 text-right">{t.col.employerCost}</th>
                <th className="p-3">{t.col.paid}</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-gray-100 dark:border-gray-700">
                  <td className="p-3">
                    {r.employee.firstName} {r.employee.lastName}
                    {r.employeeId === linkedEmployeeId && <span className="ml-1 text-gray-500">({t.you})</span>}
                    {r.employee.deletedAt && <span className="ml-1 text-gray-500">({t.former})</span>}
                    {r.source === 'wfirma' && <span className="ml-2 rounded bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 text-xs">{t.wfirma}</span>}
                    <div className="text-xs text-gray-500">{t.contractTypes[r.contract.type]}</div>
                  </td>
                  <td className="p-3 text-right">{money(r.grossAmount)}</td>
                  <td className="p-3 text-right">{money(r.netAmount)}</td>
                  <td className="p-3 text-right">{money(incomeTax(r))}</td>
                  <td className="p-3 text-right">{money(employeeZus(r))}</td>
                  <td className="p-3 text-right">{money(r.totalEmployerCost)}</td>
                  <td className="p-3">
                    {r.paidAt ? formatDate(r.paidAt) : (
                      <button className="text-blue-600 hover:underline" onClick={() => void run(() => markPaid.mutateAsync({ id: r.id, paid: true }))}>
                        {t.markPaid}
                      </button>
                    )}
                  </td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <PdfButton path={API_ENDPOINTS.HR.PAYSLIP(r.id)} fileName={payslipFileName(r.period, r.id)} label={t.payslip.download}
                      ariaLabel={fill(t.payslip.downloadFor, { what: `${r.employee.firstName} ${r.employee.lastName}` })}
                      className="mr-3 text-blue-600 hover:underline disabled:opacity-50" onError={(e) => setError(pdfErrorText(t, e))} />
                    {r.source === 'calculated' && (confirmId === r.id ? (
                      <button className="text-red-600 hover:underline" onClick={() => { setConfirmId(null); void run(() => deletePayroll.mutateAsync(r.id)); }}>
                        {t.payroll.deleteConfirm}
                      </button>
                    ) : (
                      <button className="text-gray-500 hover:text-red-600" onClick={() => setConfirmId(r.id)}>{t.delete}</button>
                    ))}
                  </td>
                </tr>
              ))}
              <tr className="border-t-2 border-gray-300 dark:border-gray-600 font-semibold">
                <td className="p-3">{t.col.total}</td>
                <td className="p-3 text-right">{formatPln(sum(rows, (r) => r.grossAmount), locale)}</td>
                <td className="p-3 text-right">{formatPln(sum(rows, (r) => r.netAmount), locale)}</td>
                <td className="p-3 text-right">{money(sumOrMissing(rows.map(incomeTax)))}</td>
                <td className="p-3 text-right">{money(sumOrMissing(rows.map(employeeZus)))}</td>
                <td className="p-3 text-right">{formatPln(sum(rows, (r) => r.totalEmployerCost), locale)}</td>
                <td className="p-3" />
                <td className="p-3" />
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {calcOpen && <CalculateMonthDialog period={period} onClose={() => setCalcOpen(false)} />}
    </div>
  );
}
