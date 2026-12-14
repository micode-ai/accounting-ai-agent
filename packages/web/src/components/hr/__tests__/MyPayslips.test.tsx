import React from 'react';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { MyPayslips } from '../MyPayslips';

let mockRows: unknown[] = [];
const usePayroll = jest.fn();

const mockFetchPdf = jest.fn().mockResolvedValue(new Blob(['%PDF']));
const mockSaveBlob = jest.fn();
jest.mock('@/lib/api/hr', () => ({ fetchPdf: (p: string) => mockFetchPdf(p) }));
jest.mock('../download', () => ({ saveBlob: (b: Blob, n: string) => mockSaveBlob(b, n) }));
jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  usePayroll: (p: unknown) => { usePayroll(p); return { data: { data: mockRows }, isLoading: false }; },
  useVacationBalance: () => ({ data: { totalEntitlement: 20, usedDays: 7, remaining: 13 }, isLoading: false }),
}));

const row = (o: Record<string, unknown>) => ({
  id: 'p', employeeId: 'e1', contractId: 'c1', period: '2026-12', source: 'calculated', externalList: '',
  grossAmount: '8000.00', netAmount: '5812.00', incomeTax: '412.00', zusEmployeeTotal: null,
  zusEmerytalne: '780.80', zusRentowe: '120.00', zusChorobowe: '196.00', zusZdrowotne: '620.00',
  totalEmployerCost: null, paidAt: '2026-12-10T00:00:00.000Z',
  employee: { id: 'e1', firstName: 'Anna', lastName: 'Nowak', deletedAt: null }, contract: { type: 'employment' }, ...o,
});

describe('MyPayslips', () => {
  beforeEach(() => {
    usePayroll.mockReset();
    mockRows = [
      row({ id: 'p12' }),
      row({ id: 'p11', period: '2026-11', source: 'wfirma', incomeTax: null, zusEmployeeTotal: null, grossAmount: '6924.18', netAmount: '5500.00', paidAt: null }),
    ];
  });

  it('asks for the selected year of the card and shows a yearly total of gross and net', () => {
    render(<MyPayslips employeeId="e1" />);
    expect(usePayroll).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'e1', year: new Date().getFullYear(), limit: 500, scope: 'hr' }));
    const total = screen.getByRole('row', { name: /total/i });
    expect(within(total).getByText(/14,924\.18/)).toBeInTheDocument();
    expect(within(total).getByText(/11,312\.00/)).toBeInTheDocument();
  });

  it('shows "not in the file" for null tax and ZUS of a wFirma row, never 0', () => {
    render(<MyPayslips employeeId="e1" />);
    const nov = screen.getByRole('row', { name: /2026-11/ });
    expect(within(nov).getAllByText('not in the file')).toHaveLength(2);
  });

  it('has no employer cost column by default', () => {
    render(<MyPayslips employeeId="e1" />);
    expect(screen.queryByText(/employer cost/i)).not.toBeInTheDocument();
  });

  it('shows the vacation balance remaining days', () => {
    render(<MyPayslips employeeId="e1" />);
    expect(screen.getByText(/13/)).toBeInTheDocument();
    expect(screen.getByText(/of 20 days/i)).toBeInTheDocument();
  });

  it('each row has a PDF download', async () => {
    mockRows = [row({ id: '0b9f2c1e-7777-4777-8777-777777777777', period: '2026-11' })];
    render(<MyPayslips employeeId="e1" />);
    fireEvent.click(within(screen.getByRole('row', { name: /2026-11/ })).getByRole('button', { name: 'Download PDF: 2026-11' }));
    await waitFor(() => expect(mockSaveBlob).toHaveBeenCalledWith(expect.any(Blob), 'pasek-2026-11-0b9f2c1e.pdf'));
    expect(mockFetchPdf).toHaveBeenCalledWith('/api/hr/payroll/0b9f2c1e-7777-4777-8777-777777777777/payslip.pdf');
  });
});
