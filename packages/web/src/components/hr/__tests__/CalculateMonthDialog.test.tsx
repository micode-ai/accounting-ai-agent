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

  it('an edited bonus hides the preview amounts of that row until saved', async () => {
    render(<CalculateMonthDialog period="2026-12" onClose={jest.fn()} />);
    await screen.findByText('Anna Nowak');
    expect(screen.getByText('8,000.00')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Bonus Anna Nowak'), { target: { value: '1000' } });
    expect(screen.queryByText('8,000.00')).not.toBeInTheDocument();
    expect(screen.getAllByText('recalculated on save').length).toBeGreaterThan(0);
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
  it("Calculate again after a 409 keeps the bonus typed for a row that is still unsaved", async () => {
    saveBatch.mutateAsync.mockRejectedValue(Object.assign(new Error("x"), { code: "already_saved", statusCode: 409 }));
    render(<CalculateMonthDialog period="2026-12" onClose={jest.fn()} />);
    await screen.findByText("Anna Nowak");
    fireEvent.change(screen.getByLabelText("Bonus Anna Nowak"), { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: "Save 2 rows" }));
    fireEvent.click(await screen.findByRole("button", { name: "Calculate again" }));
    await waitFor(() => expect(previewPayrollMonth).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("Bonus Anna Nowak")).toHaveValue(300);
  });

  it("a batch for a contract that disappeared shows its own message", async () => {
    saveBatch.mutateAsync.mockRejectedValue(Object.assign(new Error("x"), { code: "hr_contract_not_found", statusCode: 404 }));
    render(<CalculateMonthDialog period="2026-12" onClose={jest.fn()} />);
    await screen.findByText("Anna Nowak");
    fireEvent.click(screen.getByRole("button", { name: "Save 2 rows" }));
    expect(await screen.findByText(/no longer available/)).toBeInTheDocument();
  });
});
