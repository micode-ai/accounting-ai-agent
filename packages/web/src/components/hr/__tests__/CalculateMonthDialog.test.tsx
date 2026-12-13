import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CalculateMonthDialog } from '../CalculateMonthDialog';

const previewPayrollMonth = jest.fn();
const saveBatch = { mutateAsync: jest.fn() };

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/lib/api/hr', () => ({ previewPayrollMonth: (p: string) => previewPayrollMonth(p) }));
jest.mock('@/hooks/useHr', () => ({ useHrMutations: () => ({ saveBatch }) }));

const calc = (gross: number) => ({ gross, net: gross * 0.7, incomeTax: 50, totalEmployerCost: gross * 1.2, zusEmployee: { emerytalne: 1, rentowe: 1, chorobowe: 1, zdrowotne: 1 } });
const preview = {
  rows: [
    { contractId: 'c1', employeeId: 'e1', employeeName: 'Anna Nowak', contractType: 'employment', calculation: calc(8000) },
    { contractId: 'c2', employeeId: 'e2', employeeName: 'Jan Kowalski', contractType: 'board_resolution', calculation: calc(5000) },
  ],
  skipped: [{ employeeId: 'e3', employeeName: 'Ewa Lis', contractId: 'c3', reason: 'wfirma_record' }],
};

beforeEach(() => {
  jest.clearAllMocks();
  previewPayrollMonth.mockResolvedValue(preview);
  saveBatch.mutateAsync.mockResolvedValue({ saved: 1 });
});

describe('CalculateMonthDialog', () => {
  it('preview lists rows ticked and skipped rows with their reason', async () => {
    render(<CalculateMonthDialog period="2026-12" onClose={jest.fn()} />);
    expect(await screen.findByText('Anna Nowak')).toBeInTheDocument();
    expect(previewPayrollMonth).toHaveBeenCalledWith('2026-12');
    expect(screen.getAllByRole('checkbox').every((c) => (c as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByText(/Ewa Lis/)).toBeInTheDocument();
    expect(screen.getByText(/already imported from wFirma/)).toBeInTheDocument();
  });

  it('saving sends only ticked rows with edited bonuses', async () => {
    const onClose = jest.fn();
    render(<CalculateMonthDialog period="2026-12" onClose={onClose} />);
    await screen.findByText('Anna Nowak');
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    fireEvent.change(screen.getByLabelText('Bonus Anna Nowak'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 rows' }));
    await waitFor(() => expect(saveBatch.mutateAsync).toHaveBeenCalledWith({
      period: '2026-12', rows: [{ contractId: 'c1', bonuses: 500, deductions: 0 }],
    }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('a 409 already_saved shows the error and a Calculate again button; nothing is reported saved', async () => {
    saveBatch.mutateAsync.mockRejectedValue(Object.assign(new Error('x'), { code: 'already_saved', statusCode: 409 }));
    const onClose = jest.fn();
    render(<CalculateMonthDialog period="2026-12" onClose={onClose} />);
    await screen.findByText('Anna Nowak');
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 rows' }));
    expect(await screen.findByText(/saved meanwhile/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Calculate again' }));
    await waitFor(() => expect(previewPayrollMonth).toHaveBeenCalledTimes(2));
  });

  it('shows the nothing-to-calculate text for an empty preview', async () => {
    previewPayrollMonth.mockResolvedValue({ rows: [], skipped: [] });
    render(<CalculateMonthDialog period="2026-12" onClose={jest.fn()} />);
    expect(await screen.findByText('Nothing to calculate for this month.')).toBeInTheDocument();
  });
});
