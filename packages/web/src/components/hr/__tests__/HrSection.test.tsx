import React from 'react';
import { render, screen } from '@testing-library/react';
import { HrSection } from '../HrSection';

let mockAccess: { role: string; linkedEmployeeId: string | null } | undefined;
let mockTab: string | null = null;
const replace = jest.fn();

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (k: string) => (k === 'tab' ? mockTab : null) }),
  useRouter: () => ({ replace }),
  usePathname: () => '/hr',
}));
jest.mock('@/hooks/useHr', () => ({
  useHrAccess: () => ({ data: mockAccess, isLoading: false }),
}));
jest.mock('../MyPayslips', () => ({ MyPayslips: (p: { employeeId: string }) => <div>my-payslips:{p.employeeId}</div> }));
jest.mock('../PayrollTab', () => ({ PayrollTab: () => <div>payroll-tab</div> }), { virtual: true });
jest.mock('../ContractsTab', () => ({ ContractsTab: () => <div>contracts-tab</div> }), { virtual: true });

const tabNames = () => screen.queryAllByRole('tab').map((t) => t.textContent);

beforeEach(() => { mockTab = null; replace.mockReset(); });

describe('HrSection', () => {
  it('admin sees the five admin tabs and Payroll by default', () => {
    mockAccess = { role: 'admin', linkedEmployeeId: null };
    render(<HrSection />);
    expect(tabNames()).toEqual(['Payroll', 'Employees', 'Contracts', 'Absences', 'Import']);
    expect(screen.getByRole('tab', { name: 'Payroll' })).toHaveAttribute('aria-selected', 'true');
  });

  it('admin with a linked card also sees "My payslips"', () => {
    mockAccess = { role: 'admin', linkedEmployeeId: 'e1' };
    render(<HrSection />);
    expect(tabNames()).toContain('My payslips');
  });

  it('member with a linked card sees only My payslips', () => {
    mockAccess = { role: 'member', linkedEmployeeId: 'e7' };
    render(<HrSection />);
    expect(tabNames()).toEqual([]);
    expect(screen.getByText('my-payslips:e7')).toBeInTheDocument();
  });

  it('member without a card sees the ask-the-administrator text', () => {
    mockAccess = { role: 'member', linkedEmployeeId: null };
    render(<HrSection />);
    expect(screen.getByText(/ask your organization administrator/i)).toBeInTheDocument();
  });

  it('personal user (no organization) sees the admin tabs', () => {
    mockAccess = { role: 'personal', linkedEmployeeId: null };
    render(<HrSection />);
    expect(tabNames()).toEqual(['Payroll', 'Employees', 'Contracts', 'Absences', 'Import']);
  });

  it('?tab=contracts opens the Contracts tab; clicking a tab updates the address', () => {
    mockAccess = { role: 'admin', linkedEmployeeId: null };
    mockTab = 'contracts';
    render(<HrSection />);
    expect(screen.getByRole('tab', { name: 'Contracts' })).toHaveAttribute('aria-selected', 'true');
    screen.getByRole('tab', { name: 'Absences' }).click();
    expect(replace).toHaveBeenCalledWith('/hr?tab=absences', { scroll: false });
  });
});
