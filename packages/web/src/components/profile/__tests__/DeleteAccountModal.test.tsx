import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import en from '@/i18n/locales/en.json';
import { DeleteAccountModal } from '../DeleteAccountModal';
import { deleteAccount } from '@/lib/api/auth';
import { ApiError } from '@/lib/api/api-client';
import { useAuth } from '@/contexts/AuthContext';

jest.mock('@/lib/api/auth', () => ({ deleteAccount: jest.fn() }));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: jest.fn() }));
jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/components/LocaleLink', () => ({
  LocaleLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const t = en.accountDeletion.modal;
const mockDelete = deleteAccount as jest.Mock;
const mockUseAuth = useAuth as jest.Mock;
const logout = jest.fn();

function setup(user: Record<string, unknown> = {}) {
  mockUseAuth.mockReturnValue({ user: { email: 'jan@firma.pl', hasPassword: true, ...user }, logout });
  render(<DeleteAccountModal open onOpenChange={jest.fn()} />);
  return screen.getByRole('button', { name: t.confirm });
}

describe('DeleteAccountModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('stays disabled until the typed email matches and a password is entered', () => {
    const submit = setup();
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t.emailLabel), { target: { value: 'JAN@firma.pl ' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t.passwordLabel), { target: { value: 'pw' } });
    expect(submit).not.toBeDisabled();
  });

  it('does not ask an OAuth-only account for a password and sends only the email', async () => {
    mockDelete.mockResolvedValue(undefined);
    const replace = jest.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, replace }, writable: true });
    const submit = setup({ hasPassword: false });
    expect(screen.queryByLabelText(t.passwordLabel)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t.emailLabel), { target: { value: 'jan@firma.pl' } });
    fireEvent.click(submit);
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith({ confirmEmail: 'jan@firma.pl' }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(replace).toHaveBeenCalledWith('/');
  });

  it('explains the org-admin refusal', async () => {
    mockDelete.mockRejectedValue(new ApiError('org_admin_has_members', 'x', undefined, 409));
    const submit = setup();
    fireEvent.change(screen.getByLabelText(t.emailLabel), { target: { value: 'jan@firma.pl' } });
    fireEvent.change(screen.getByLabelText(t.passwordLabel), { target: { value: 'pw' } });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent(t.errors.org_admin_has_members);
    expect(logout).not.toHaveBeenCalled();
  });
});
