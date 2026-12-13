import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { ContractsTab } from '../ContractsTab';

const useContracts = jest.fn();
const mutations = {
  createContract: { mutateAsync: jest.fn().mockResolvedValue({ id: 'c9' }) },
  updateContract: { mutateAsync: jest.fn().mockResolvedValue({ id: 'c1' }) },
  terminateContract: { mutateAsync: jest.fn().mockResolvedValue({ id: 'c1' }) },
};

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  useContracts: (q: unknown) => useContracts(q),
  useEmployees: () => ({
    data: { data: [
      { id: '11111111-1111-1111-1111-111111111111', firstName: 'Anna', lastName: 'Nowak', deletedAt: null },
      { id: '22222222-2222-2222-2222-222222222222', firstName: 'Jan', lastName: 'Kowalski', deletedAt: null },
    ], total: 2 },
  }),
  useHrMutations: () => mutations,
}));

const contract = (o: Record<string, unknown> = {}) => ({
  id: 'c1', employeeId: '11111111-1111-1111-1111-111111111111', type: 'employment', status: 'active', source: 'manual',
  externalNumber: null, startDate: '2026-01-01T00:00:00.000Z', endDate: null, baseSalaryGross: '8000.00', agreedNet: null,
  pit2Filed: true, notes: null, employee: { id: '11111111-1111-1111-1111-111111111111', firstName: 'Anna', lastName: 'Nowak' }, ...o,
});

beforeEach(() => {
  jest.clearAllMocks();
  useContracts.mockReturnValue({ data: { data: [contract()], total: 1 }, isLoading: false });
});

describe('ContractsTab', () => {
  it('lists contracts filtered by employee and status', () => {
    render(<ContractsTab />);
    expect(within(screen.getByRole('list')).getByText(/Anna Nowak/)).toBeInTheDocument();
    expect(useContracts).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 100 }));
    fireEvent.change(screen.getByLabelText('All employees'), { target: { value: '22222222-2222-2222-2222-222222222222' } });
    fireEvent.change(screen.getByLabelText('All statuses'), { target: { value: 'active' } });
    expect(useContracts).toHaveBeenLastCalledWith(expect.objectContaining({
      employeeId: '22222222-2222-2222-2222-222222222222', status: 'active', limit: 100,
    }));
  });

  it('the form creates a mandate contract', async () => {
    render(<ContractsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Add contract' }));
    const form = screen.getByRole('form');
    fireEvent.change(within(form).getByLabelText('Employee'), { target: { value: '22222222-2222-2222-2222-222222222222' } });
    fireEvent.change(within(form).getByLabelText('Type'), { target: { value: 'mandate_contract' } });
    fireEvent.change(within(form).getByLabelText('From'), { target: { value: '2026-12-01' } });
    fireEvent.change(within(form).getByLabelText('Gross salary'), { target: { value: '3000' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.createContract.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      employeeId: '22222222-2222-2222-2222-222222222222', type: 'mandate_contract', startDate: '2026-12-01',
      baseSalaryGross: 3000, status: 'active',
    })));
  });

  it('a wFirma contract shows only the PIT-2 and notes controls', async () => {
    useContracts.mockReturnValue({ data: { data: [contract({ source: 'wfirma', externalNumber: 'UZ/1/2026' })], total: 1 }, isLoading: false });
    render(<ContractsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form');
    expect(within(form).getByText('Imported from wFirma: only PIT-2 and notes can be changed.')).toBeInTheDocument();
    expect(within(form).queryByLabelText('Gross salary')).not.toBeInTheDocument();
    expect(within(form).queryByLabelText('Type')).not.toBeInTheDocument();
    fireEvent.click(within(form).getByLabelText('PIT-2 filed'));
    fireEvent.change(within(form).getByLabelText('Notes'), { target: { value: 'x' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.updateContract.mutateAsync).toHaveBeenCalledWith({ id: 'c1', data: { pit2Filed: false, notes: 'x' } }));
    expect(screen.queryByRole('button', { name: 'Terminate' })).not.toBeInTheDocument();
  });

  it('terminate asks for an end date and calls PATCH terminate', async () => {
    render(<ContractsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Terminate' }));
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.terminateContract.mutateAsync).toHaveBeenCalledWith({ id: 'c1', endDate: '2026-12-31' }));
  });
  it("editing can clear the end date and set 50% author costs", async () => {
    useContracts.mockReturnValue({ data: { data: [contract({ type: "work_contract", endDate: "2026-12-31T00:00:00.000Z" })], total: 1 }, isLoading: false });
    render(<ContractsTab />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form");
    fireEvent.change(within(form).getByLabelText("To"), { target: { value: "" } });
    fireEvent.change(within(form).getByLabelText("Tax-deductible costs"), { target: { value: "50" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mutations.updateContract.mutateAsync).toHaveBeenCalledWith({
      id: "c1", data: expect.objectContaining({ endDate: null, costDeductionRate: 50 }),
    }));
  });
});
