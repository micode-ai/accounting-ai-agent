import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EmployerLine } from '../EmployerLine';

let mockEmployer: { name: string; nip: string | null; nipInvalid?: boolean; editable: boolean } | undefined;
const updateEmployerNip = { mutateAsync: jest.fn() };

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  useEmployer: () => ({ data: mockEmployer }),
  useHrMutations: () => ({ updateEmployerNip }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockEmployer = { name: 'Firma Testowa', nip: '5260250274', editable: true };
});

describe('EmployerLine', () => {
  it('shows name and formatted nip', () => {
    render(<EmployerLine />);
    expect(screen.getByText(/Firma Testowa/)).toBeInTheDocument();
    expect(screen.getByText(/526-025-02-74/)).toBeInTheDocument();
  });

  it('admin edits nip', async () => {
    updateEmployerNip.mutateAsync.mockResolvedValue({});
    render(<EmployerLine />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('NIP'), { target: { value: '526-025-02-74' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateEmployerNip.mutateAsync).toHaveBeenCalledWith('526-025-02-74'));
  });

  it('invalid nip error is shown', async () => {
    updateEmployerNip.mutateAsync.mockRejectedValue(Object.assign(new Error('x'), { code: 'hr_invalid_nip' }));
    render(<EmployerLine />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('NIP'), { target: { value: '5260250275' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('This NIP is not valid. Check the 10 digits.')).toBeInTheDocument();
  });

  it('missing nip hint for admin', () => {
    mockEmployer = { name: 'Firma Testowa', nip: null, editable: true };
    render(<EmployerLine />);
    expect(screen.getByText('Add the company NIP — it will appear on payslips.')).toBeInTheDocument();
  });

  it('personal owner sees KSeF hint, no edit', () => {
    mockEmployer = { name: 'Jan Testowy', nip: null, editable: false };
    render(<EmployerLine />);
    expect(screen.getByText('Your NIP from the KSeF settings appears on payslips — set it up there.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
  });

  it('an invalid KSeF NIP is called out', () => {
    mockEmployer = { name: 'Jan Testowy', nip: null, nipInvalid: true, editable: false };
    render(<EmployerLine />);
    expect(screen.getByText('The NIP in your KSeF settings is not valid, so payslips show none — fix it there.')).toBeInTheDocument();
  });
});
