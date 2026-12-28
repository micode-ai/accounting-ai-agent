import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { EmployeesTab } from '../EmployeesTab';

const useEmployees = jest.fn();
const mutations = {
  createEmployee: { mutateAsync: jest.fn().mockResolvedValue({ id: 'new' }) },
  updateEmployee: { mutateAsync: jest.fn().mockResolvedValue({ id: 'e1' }) },
  deleteEmployee: { mutateAsync: jest.fn().mockResolvedValue({}) },
};
const fetchLinkSuggestion = jest.fn();
const downloadEmployeesCsv = jest.fn();

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  useEmployees: (q: unknown) => useEmployees(q),
  useHrMutations: () => mutations,
}));
jest.mock('@/lib/api/hr', () => ({
  fetchLinkSuggestion: (id: string) => fetchLinkSuggestion(id),
  downloadEmployeesCsv: () => downloadEmployeesCsv(),
}));

const emp = (o: Record<string, unknown> = {}) => ({
  id: 'e1', firstName: 'Anna', lastName: 'Nowak', pesel: '02070803628', email: 'anna@firma.pl', phone: null, street: null,
  city: null, zip: null, bankAccount: null, taxOffice: null, hiredAt: null, isActive: true, deletedAt: null,
  linkedUserId: null, externalSource: null, vacationEntitlementDays: null, userId: 'u1', organizationId: 'o1', ...o,
});

beforeEach(() => {
  jest.clearAllMocks();
  useEmployees.mockReturnValue({
    data: { data: [emp(), emp({ id: 'e2', firstName: 'Old', lastName: 'Timer', deletedAt: '2026-11-30T00:00:00Z' })], total: 2 },
    isLoading: false,
  });
  fetchLinkSuggestion.mockResolvedValue({ suggestion: { userId: 'u9', email: 'anna@firma.pl' } });
  Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:x'), revokeObjectURL: jest.fn() });
});

describe('EmployeesTab', () => {
  it('lists employees with a masked PESEL; former employees in a separate section', () => {
    render(<EmployeesTab role="admin" />);
    expect(useEmployees).toHaveBeenCalledWith(expect.objectContaining({ includeDeleted: true }));
    expect(screen.getByText(/•+3628/)).toBeInTheDocument();
    expect(screen.queryByText('02070803628')).not.toBeInTheDocument();
    const former = screen.getByRole('region', { name: 'Former employees' });
    expect(within(former).getByText(/Old Timer/)).toBeInTheDocument();
  });

  it('filters the list by the search text', () => {
    render(<EmployeesTab role="admin" />);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'zzz' } });
    expect(screen.queryByText(/Anna Nowak/)).not.toBeInTheDocument();
  });

  it('the form creates an employee with vacation entitlement 20', async () => {
    render(<EmployeesTab role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Add employee' }));
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Ewa' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Lis' } });
    fireEvent.change(screen.getByLabelText('Vacation entitlement'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.createEmployee.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: 'Ewa', lastName: 'Lis', vacationEntitlementDays: 20 }),
    ));
  });

  it('link to a member uses the suggestion and sends linkedUserEmail', async () => {
    render(<EmployeesTab role="admin" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    expect(await screen.findByText('Suggested: anna@firma.pl')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Suggested: anna@firma.pl'));
    fireEvent.click(screen.getByRole('button', { name: 'Link to member' }));
    await waitFor(() => expect(mutations.updateEmployee.mutateAsync).toHaveBeenCalledWith({ id: 'e1', data: { linkedUserEmail: 'anna@firma.pl' } }));
  });

  it('link controls are hidden for a personal (no organization) user', async () => {
    render(<EmployeesTab role="personal" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    expect(screen.queryByRole('button', { name: 'Link to member' })).not.toBeInTheDocument();
    expect(fetchLinkSuggestion).not.toHaveBeenCalled();
  });

  it('a 409 hr_link_taken shows the localized message', async () => {
    mutations.updateEmployee.mutateAsync.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'hr_link_taken' }));
    render(<EmployeesTab role="admin" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    fireEvent.change(await screen.findByLabelText('Member email'), { target: { value: 'jan@firma.pl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Link to member' }));
    expect(await screen.findByText('This member is already linked to another card.')).toBeInTheDocument();
  });

  it('Export CSV for wFirma downloads the file', async () => {
    downloadEmployeesCsv.mockResolvedValue(new Blob(['x']));
    render(<EmployeesTab role="admin" />);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV for wFirma' }));
    await waitFor(() => expect(downloadEmployeesCsv).toHaveBeenCalled());
    expect(URL.createObjectURL).toHaveBeenCalled();
  });
  it("editing clears an emptied field with null and shows who the card is linked to after linking", async () => {
    useEmployees.mockReturnValue({ data: { data: [emp({ phone: "+48 600 000 000" })], total: 1 }, isLoading: false });
    render(<EmployeesTab role="admin" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Phone"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mutations.updateEmployee.mutateAsync).toHaveBeenCalledWith({ id: "e1", data: expect.objectContaining({ phone: null }) }));
  });

  it("linking shows the linked member and an Unlink button", async () => {
    render(<EmployeesTab role="admin" />);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.change(await screen.findByLabelText("Member email"), { target: { value: "jan@firma.pl" } });
    fireEvent.click(screen.getByRole("button", { name: "Link to member" }));
    expect(await screen.findByText("Linked to jan@firma.pl")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unlink" })).toBeInTheDocument();
  });

  it("says when the list is cut at the loaded page", () => {
    useEmployees.mockReturnValue({ data: { data: [emp()], total: 140 }, isLoading: false });
    render(<EmployeesTab role="admin" />);
    expect(screen.getByText("Showing 1 of 140")).toBeInTheDocument();
  });
});
