'use client';

import React from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useHrAccess, useHrChecks } from '@/hooks/useHr';
import { useHrT } from './i18n';
import { MyPayslips } from './MyPayslips';
import { PayrollTab } from './PayrollTab';
import { EmployeesTab } from './EmployeesTab';
import { ContractsTab } from './ContractsTab';
import { AbsencesTab } from './AbsencesTab';
import { ImportTab } from './ImportTab';
import { ChecksTab } from './ChecksTab';

export type HrTabId = 'payroll' | 'checks' | 'employees' | 'contracts' | 'absences' | 'import' | 'mine';
const ADMIN_TABS: HrTabId[] = ['payroll', 'checks', 'employees', 'contracts', 'absences', 'import'];

/** /hr: the admin (or JDG owner) screen with tabs, or a member's own payslips. */
export function HrSection() {
  const { t } = useHrT();
  const { data: access, isLoading, isError, refetch } = useHrAccess() as ReturnType<typeof useHrAccess> & { isError?: boolean };
  const router = useRouter();
  const pathname = usePathname() ?? '/hr';
  const params = useSearchParams();
  // Checks are for whoever runs the payroll; members never load them.
  const canCheck = access?.role === 'admin' || access?.role === 'personal';
  const checks = useHrChecks(canCheck).data;

  if (isLoading) return <p className="text-sm text-gray-500">{t.loading}</p>;
  if (isError || !access) {
    return (
      <div className="text-sm text-gray-600">
        {t.loadError}{' '}
        <button className="underline" onClick={() => refetch?.()}>{t.retry}</button>
      </div>
    );
  }

  if (access.role === 'member') {
    return access.linkedEmployeeId
      ? <MyPayslips employeeId={access.linkedEmployeeId} />
      : <p className="rounded-lg bg-white dark:bg-gray-800 p-6 text-gray-700 dark:text-gray-200 shadow-sm">{t.askAdmin}</p>;
  }

  const tabs: HrTabId[] = access.linkedEmployeeId ? [...ADMIN_TABS, 'mine'] : ADMIN_TABS;
  const requested = params?.get('tab') as HrTabId | null;
  const active: HrTabId = requested && tabs.includes(requested) ? requested : 'payroll';
  const go = (tab: string, period?: string) =>
    router.replace(`${pathname}?tab=${tab}${period ? `&period=${period}` : ''}`, { scroll: false });
  const openChecks = checks ? checks.counts.urgent + checks.counts.normal : 0;

  return (
    <div className="space-y-4">
      <div role="tablist" className="flex flex-wrap gap-1 border-b border-gray-200 dark:border-gray-700">
        {tabs.map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={id === active}
            onClick={() => go(id)}
            className={`px-3 py-2 text-sm rounded-t-md ${id === active
              ? 'border-b-2 border-blue-600 font-medium text-blue-700 dark:text-blue-300'
              : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'}`}
          >
            {t.tabs[id]}
            {id === 'checks' && openChecks > 0 && (
              <span className={`ml-1.5 rounded-full px-1.5 text-xs text-white ${checks?.counts.urgent ? 'bg-red-600' : 'bg-gray-500'}`}>{openChecks}</span>
            )}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {active === 'payroll' && <PayrollTab onNavigate={go} linkedEmployeeId={access.linkedEmployeeId} role={access.role} />}
        {active === 'checks' && <ChecksTab onNavigate={go} />}
        {active === 'employees' && <EmployeesTab role={access.role} />}
        {active === 'contracts' && <ContractsTab />}
        {active === 'absences' && <AbsencesTab />}
        {active === 'import' && <ImportTab />}
        {active === 'mine' && access.linkedEmployeeId && <MyPayslips employeeId={access.linkedEmployeeId} showEmployerCost />}
      </div>
    </div>
  );
}
