'use client';

import React, { useState } from 'react';
import { usePayroll, useVacationBalance } from '@/hooks/useHr';
import { useHrT, fill } from './i18n';
import { formatPln, num, round2 } from './money';
import { employeeZus, incomeTax, formatDate, sumOrMissing } from './payroll-cells';
import { PdfButton, payslipFileName, pdfErrorText } from './PdfButton';
import { API_ENDPOINTS } from '@/lib/api/endpoints';

interface Props {
  employeeId: string;
  /** Only for someone who can write the record (an admin's own card); a member never gets the figure anyway. */
  showEmployerCost?: boolean;
}

/** An employee's own payslips for a year, a yearly total and their vacation balance. */
export function MyPayslips({ employeeId, showEmployerCost = false }: Props) {
  const { t, locale } = useHrT();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [error, setError] = useState<string | null>(null);
  const { data, isLoading } = usePayroll({ employeeId, year, limit: 500, scope: 'hr' });
  const vacation = useVacationBalance(employeeId, year).data;
  const rows = [...(data?.data ?? [])].sort((a, b) => b.period.localeCompare(a.period));
  const money = (v: number | string | null) => formatPln(v, locale, t.notInFile);
  const gross = round2(rows.reduce((s, r) => s + (num(r.grossAmount) ?? 0), 0));
  const net = round2(rows.reduce((s, r) => s + (num(r.netAmount) ?? 0), 0));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <label className="text-sm text-gray-600 dark:text-gray-300" htmlFor="hr-year">{t.year}</label>
        <select
          id="hr-year"
          className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1 text-sm"
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
        >
          {[0, 1, 2, 3, 4].map((d) => <option key={d} value={thisYear - d}>{thisYear - d}</option>)}
        </select>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {isLoading ? (
        <p className="text-sm text-gray-500">{t.loading}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 dark:text-gray-400">
                <th className="py-2 pr-4">{t.col.month}</th>
                <th className="py-2 pr-4 text-right">{t.col.gross}</th>
                <th className="py-2 pr-4 text-right">{t.col.zus}</th>
                <th className="py-2 pr-4 text-right">{t.col.tax}</th>
                <th className="py-2 pr-4 text-right">{t.col.net}</th>
                {showEmployerCost && <th className="py-2 pr-4 text-right">{t.col.employerCost}</th>}
                <th className="py-2">{t.col.paid}</th>
                <th className="py-2"><span className="sr-only">PDF</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-gray-100 dark:border-gray-700">
                  <td className="py-2 pr-4">{r.period}{r.source === 'wfirma' ? ` (${t.wfirma})` : ''}</td>
                  <td className="py-2 pr-4 text-right">{money(r.grossAmount)}</td>
                  <td className="py-2 pr-4 text-right">{money(employeeZus(r))}</td>
                  <td className="py-2 pr-4 text-right">{money(incomeTax(r))}</td>
                  <td className="py-2 pr-4 text-right">{money(r.netAmount)}</td>
                  {showEmployerCost && <td className="py-2 pr-4 text-right">{money(r.totalEmployerCost)}</td>}
                  <td className="py-2">{r.paidAt ? formatDate(r.paidAt) : t.unpaid}</td>
                  <td className="py-2 text-right">
                    <PdfButton path={API_ENDPOINTS.HR.PAYSLIP(r.id)} fileName={payslipFileName(r.period, r.id)} label={t.payslip.download}
                      ariaLabel={fill(t.payslip.downloadFor, { what: r.period })}
                      className="text-blue-600 hover:underline disabled:opacity-50" onError={(e) => setError(pdfErrorText(t, e))} />
                  </td>
                </tr>
              ))}
              <tr className="border-t-2 border-gray-300 dark:border-gray-600 font-semibold">
                <td className="py-2 pr-4">{t.col.total}</td>
                <td className="py-2 pr-4 text-right">{formatPln(gross, locale)}</td>
                <td className="py-2 pr-4 text-right">{money(sumOrMissing(rows.map(employeeZus)))}</td>
                <td className="py-2 pr-4 text-right">{money(sumOrMissing(rows.map(incomeTax)))}</td>
                <td className="py-2 pr-4 text-right">{formatPln(net, locale)}</td>
                {showEmployerCost && <td className="py-2 pr-4" />}
                <td className="py-2" />
                <td className="py-2" />
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {vacation && (
        <div className="rounded-lg bg-white dark:bg-gray-800 p-4 shadow-sm">
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-200">{t.vacation.title} {year}</h3>
          <p className="text-lg font-semibold">{fill(t.vacation.remaining, { remaining: vacation.remaining })}</p>
          <p className="text-sm text-gray-500">{fill(t.vacation.ofDays, { total: vacation.totalEntitlement, used: vacation.usedDays })}</p>
        </div>
      )}
    </div>
  );
}
