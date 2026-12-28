import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { AbsencesTab } from '../AbsencesTab';

const useAbsences = jest.fn();
const useVacationBalance = jest.fn();
const mutations = {
  createAbsence: { mutateAsync: jest.fn().mockResolvedValue({ id: 'a9' }) },
  updateAbsence: { mutateAsync: jest.fn().mockResolvedValue({ id: 'a1' }) },
  deleteAbsence: { mutateAsync: jest.fn().mockResolvedValue({}) },
};
const E1 = '11111111-1111-1111-1111-111111111111';

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  useAbsences: (q: unknown) => useAbsences(q),
  useVacationBalance: (id: unknown, year: unknown) => useVacationBalance(id, year),
  useEmployees: () => ({ data: { data: [{ id: E1, firstName: 'Anna', lastName: 'Nowak', deletedAt: null }], total: 1 } }),
  useHrMutations: () => mutations,
}));

const absence = (o: Record<string, unknown> = {}) => ({
  id: 'a1', employeeId: E1, type: 'sick_leave', startDate: '2026-03-02T00:00:00.000Z', endDate: '2026-03-04T00:00:00.000Z',
  businessDays: 3, notes: null, employee: { id: E1, firstName: 'Anna', lastName: 'Nowak' }, ...o,
});

beforeEach(() => {
  jest.clearAllMocks();
  useAbsences.mockReturnValue({ data: { data: [absence()], total: 1 }, isLoading: false });
  useVacationBalance.mockReturnValue({ data: undefined });
});

describe('AbsencesTab', () => {
  it('lists absences and adds a vacation', async () => {
    render(<AbsencesTab />);
    const list = screen.getByRole('list');
    expect(within(list).getByText(/Anna Nowak/)).toBeInTheDocument();
    expect(within(list).getByText(/Sick leave/)).toBeInTheDocument();
    expect(useAbsences).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 100, year: new Date().getFullYear() }));
    fireEvent.click(screen.getByRole('button', { name: 'Add absence' }));
    const form = screen.getByRole('form');
    fireEvent.change(within(form).getByLabelText('Employee'), { target: { value: E1 } });
    fireEvent.change(within(form).getByLabelText('Type'), { target: { value: 'vacation' } });
    fireEvent.change(within(form).getByLabelText('From'), { target: { value: '2026-07-06' } });
    fireEvent.change(within(form).getByLabelText('To'), { target: { value: '2026-07-10' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.createAbsence.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      employeeId: E1, type: 'vacation', startDate: '2026-07-06', endDate: '2026-07-10',
    })));
  });

  it("shows the selected employee's vacation balance for the year from the stored entitlement", () => {
    useVacationBalance.mockReturnValue({ data: { totalEntitlement: 20, usedDays: 5, remaining: 15 } });
    render(<AbsencesTab />);
    fireEvent.change(screen.getByLabelText('All employees'), { target: { value: E1 } });
    expect(useVacationBalance).toHaveBeenLastCalledWith(E1, new Date().getFullYear());
    expect(screen.getByText('15 days left')).toBeInTheDocument();
    expect(screen.getByText(/of 20 days, used 5/)).toBeInTheDocument();
  });

  it('edit and delete call the API and refresh', async () => {
    render(<AbsencesTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form');
    fireEvent.change(within(form).getByLabelText('To'), { target: { value: '2026-03-05' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.updateAbsence.mutateAsync).toHaveBeenCalledWith({
      id: 'a1', data: expect.objectContaining({ endDate: '2026-03-05' }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this record?' }));
    await waitFor(() => expect(mutations.deleteAbsence.mutateAsync).toHaveBeenCalledWith('a1'));
  });
});
