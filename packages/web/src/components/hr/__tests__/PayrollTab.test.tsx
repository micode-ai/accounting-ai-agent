import React from 'react';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { PayrollTab } from '../PayrollTab';

let mockRows: Record<string, unknown>[] = [];
let mockEmployeesTotal = 3;
const usePayroll = jest.fn();
const mutations = {
  markPaid: { mutateAsync: jest.fn().mockResolvedValue({}) },
  deletePayroll: { mutateAsync: jest.fn().mockResolvedValue({}) },
  saveBatch: { mutateAsync: jest.fn() },
};

const mockFetchPdf = jest.fn().mockResolvedValue(new Blob(['%PDF']));
const mockSaveBlob = jest.fn();
jest.mock('@/lib/api/hr', () => ({ fetchPdf: (p: string) => mockFetchPdf(p) }));
jest.mock('../download', () => ({ saveBlob: (b: Blob, n: string) => mockSaveBlob(b, n) }));
jest.mock('../EmployerLine', () => ({ EmployerLine: () => <div>employer-line</div> }));
jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
let mockPeriodParam: string | null = null;
let mockCheckItems: { period: string | null }[] = [];
jest.mock('next/navigation', () => ({ useSearchParams: () => ({ get: (k: string) => (k === 'period' ? mockPeriodParam : null) }) }));
jest.mock('@/hooks/useHr', () => ({
  useHrChecks: () => ({ data: { items: mockCheckItems, counts: { urgent: 0, normal: mockCheckItems.length }, muted: [] } }),
  usePayroll: (q: unknown) => { usePayroll(q); return { data: { data: mockRows, total: mockRows.length }, isLoading: false }; },
  useEmployees: () => ({ data: { data: [], total: mockEmployeesTotal }, isLoading: false }),
  useHrMutations: () => mutations,
}));
jest.mock('../CalculateMonthDialog', () => ({ CalculateMonthDialog: ({ period }: { period: string }) => <div>calc-dialog:{period}</div> }));

const row = (o: Record<string, unknown> = {}) => ({
  id: 'p1', employeeId: 'e1', contractId: 'c1', period: '2026-12', source: 'calculated', externalList: '',
  grossAmount: '1000.00', netAmount: '700.00', incomeTax: '50.00', zusEmployeeTotal: null, zusEmerytalne: '97.60',
  zusRentowe: '15.00', zusChorobowe: '24.50', zusZdrowotne: '77.60', totalEmployerCost: '1200.00', paidAt: null,
  employee: { id: 'e1', firstName: 'Anna', lastName: 'Nowak', deletedAt: null, linkedUserId: null },
  contract: { type: 'employment' }, ...o,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockEmployeesTotal = 3;
  mockRows = [row()];
  mockPeriodParam = null;
  mockCheckItems = [];
});

describe('PayrollTab', () => {
  it('asks for every row of the month and lists them with a totals row (25 rows → 25 + total)', () => {
    mockRows = Array.from({ length: 25 }, (_, i) => row({ id: `p${i}`, employee: { id: `e${i}`, firstName: 'P', lastName: `N${i}`, deletedAt: null } }));
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    expect(usePayroll).toHaveBeenCalledWith(expect.objectContaining({ limit: 500, scope: 'hr' }));
    const body = screen.getAllByRole('row').slice(1);
    expect(body).toHaveLength(26);
    expect(within(body[25]).getByText('25,000.00')).toBeInTheDocument();
    expect(within(body[25]).getByText('1,250.00')).toBeInTheDocument(); // tax 25 x 50
    expect(within(body[25]).getByText('5,367.50')).toBeInTheDocument(); // employee ZUS 25 x 214.70
  });

  it('labels wFirma rows, hides delete for them, shows "not in the file" for null tax', () => {
    mockRows = [row({ id: 'w1', source: 'wfirma', incomeTax: null, zusEmployeeTotal: null })];
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    const r = screen.getAllByRole('row')[1];
    expect(within(r).getByText(/wFirma/)).toBeInTheDocument();
    expect(within(r).getAllByText('not in the file')).toHaveLength(2);
    expect(within(r).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    const total = screen.getAllByRole('row')[2];
    expect(within(total).getAllByText('not in the file')).toHaveLength(2); // a partial sum is never shown as complete
  });

  it("labels a former employee and the caller's own row", () => {
    mockRows = [
      row({ id: 'a', employee: { id: 'e1', firstName: 'Old', lastName: 'Timer', deletedAt: '2026-11-30T00:00:00Z' } }),
      row({ id: 'b', employeeId: 'e2', employee: { id: 'e2', firstName: 'Me', lastName: 'Owner', deletedAt: null } }),
    ];
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId="e2" role="admin" />);
    expect(screen.getByText(/former/)).toBeInTheDocument();
    expect(screen.getByText(/\(you\)/)).toBeInTheDocument();
  });

  it('mark paid calls the mutation', async () => {
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark paid' }));
    await waitFor(() => expect(mutations.markPaid.mutateAsync).toHaveBeenCalledWith({ id: 'p1', paid: true }));
  });

  it('delete removes a calculated row after confirmation', async () => {
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(mutations.deletePayroll.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete this calculated payroll record?' }));
    await waitFor(() => expect(mutations.deletePayroll.mutateAsync).toHaveBeenCalledWith('p1'));
  });

  it('Upload from wFirma switches to the Import tab; Calculate month opens the dialog', () => {
    const onNavigate = jest.fn();
    render(<PayrollTab onNavigate={onNavigate} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Upload from wFirma' }));
    expect(onNavigate).toHaveBeenCalledWith('import');
    fireEvent.click(screen.getByRole('button', { name: 'Calculate month' }));
    expect(screen.getByText(/calc-dialog:\d{4}-\d{2}/)).toBeInTheDocument();
  });

  it('an empty month for an admin with no employees shows the add-employee / upload hint', () => {
    mockRows = [];
    mockEmployeesTotal = 0;
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    expect(screen.getByText(/No payroll yet\. Add an employee/)).toBeInTheDocument();
  });
  it("the default month is the local calendar month", () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 1, 0, 30));
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    expect(usePayroll).toHaveBeenCalledWith(expect.objectContaining({ period: "2026-12" }));
    jest.useRealTimers();
  });

  it('PayrollTab reads period from the url', () => {
    mockPeriodParam = '2026-07';
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    expect(usePayroll).toHaveBeenCalledWith(expect.objectContaining({ period: '2026-07' }));
  });

  it('PayrollTab banner for selected month', () => {
    mockPeriodParam = '2026-11';
    mockCheckItems = [{ period: '2026-11' }, { period: '2026-11' }, { period: '2026-10' }];
    const go = jest.fn();
    render(<PayrollTab onNavigate={go} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: /2 checks for this month/ }));
    expect(go).toHaveBeenCalledWith('checks');
  });

  it('changing the month keeps the url in step', () => {
    const go = jest.fn();
    render(<PayrollTab onNavigate={go} linkedEmployeeId={null} role="admin" />);
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-08' } });
    expect(go).toHaveBeenCalledWith('payroll', '2026-08');
  });

  it('admin can download the whole month', async () => {
    mockPeriodParam = '2026-11';
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    expect(screen.getByText('employer-line')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Whole month (PDF)' }));
    await waitFor(() => expect(mockSaveBlob).toHaveBeenCalledWith(expect.any(Blob), 'paski-2026-11.pdf'));
    expect(mockFetchPdf).toHaveBeenCalledWith('/api/hr/payroll/payslips.pdf?period=2026-11');
  });

  it('each row downloads its payslip', async () => {
    mockRows = [row({ id: '0b9f2c1e-7777-4777-8777-777777777777', period: '2026-11' })];
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(within(screen.getAllByRole('row')[1]).getByRole('button', { name: 'Download PDF: Anna Nowak' }));
    await waitFor(() => expect(mockFetchPdf).toHaveBeenCalledWith('/api/hr/payroll/0b9f2c1e-7777-4777-8777-777777777777/payslip.pdf'));
  });

  it('no month button or employer line for a member', () => {
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="member" />);
    expect(screen.queryByRole('button', { name: 'Whole month (PDF)' })).not.toBeInTheDocument();
    expect(screen.queryByText('employer-line')).not.toBeInTheDocument();
  });

  it('month button disabled when no rows', () => {
    mockRows = [];
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="personal" />);
    expect(screen.getByRole('button', { name: 'Whole month (PDF)' })).toBeDisabled();
  });

  it('a failed download shows an error', async () => {
    mockFetchPdf.mockRejectedValueOnce(new Error('download_failed'));
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Whole month (PDF)' }));
    expect(await screen.findByText('Could not download the PDF. Try again.')).toBeInTheDocument();
  });

  it('an empty month says so instead of a generic failure', async () => {
    mockFetchPdf.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'hr_payslips_empty' }));
    render(<PayrollTab onNavigate={jest.fn()} linkedEmployeeId={null} role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Whole month (PDF)' }));
    expect(await screen.findByText('There is no payroll for this month.')).toBeInTheDocument();
  });
});
