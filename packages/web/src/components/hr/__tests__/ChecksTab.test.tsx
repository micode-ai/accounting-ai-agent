import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { ChecksTab } from '../ChecksTab';

const ID = '6f1c2b1e-1111-4111-8111-111111111111';
let mockData: unknown;
const mutations = {
  dismissCheck: { mutateAsync: jest.fn().mockResolvedValue(undefined) },
  undismissCheck: { mutateAsync: jest.fn().mockResolvedValue(undefined) },
  muteReconciliation: { mutateAsync: jest.fn().mockResolvedValue(undefined) },
  unmuteReconciliation: { mutateAsync: jest.fn().mockResolvedValue(undefined) },
};

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useHr', () => ({
  useHrChecks: () => ({ data: mockData, isLoading: false }),
  useHrMutations: () => mutations,
}));

const item = (o: Record<string, unknown>) => ({
  key: 'k', type: 'reconciliation', severity: 'normal', employeeId: 'e1', employeeName: 'Anna Testowa', contractId: 'c1',
  period: '2026-11', importId: null, payrollRecordId: null, ...o,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockData = {
    items: [
      item({ key: `unpaid:${ID}`, type: 'unpaid', severity: 'urgent', payrollRecordId: ID, list: '1/11/2026' }),
      item({ key: 'reconciliation:e1:c1:2026-11', mismatches: [{ field: 'tax', wfirma: 300, ours: 312 }] }),
    ],
    counts: { urgent: 1, normal: 1 },
    muted: [{ employeeId: 'e2', name: 'Jan Probny' }],
  };
});

describe('ChecksTab', () => {
  it('ChecksTab lists items with reason and figures', () => {
    render(<ChecksTab onNavigate={jest.fn()} />);
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]).getByText(/1\/11\/2026/)).toBeInTheDocument();
    expect(within(rows[1]).getByText(/Anna Testowa/)).toBeInTheDocument();
    expect(within(rows[1]).getAllByText(/2026-11/).length).toBeGreaterThan(0);
    expect(within(rows[1]).getByText(/300\.00/)).toBeInTheDocument();
    expect(within(rows[1]).getByText(/312\.00/)).toBeInTheDocument();
  });

  it('dismiss calls the api with the key', () => {
    render(<ChecksTab onNavigate={jest.fn()} />);
    fireEvent.click(within(screen.getAllByRole('listitem')[0]).getByRole('button', { name: 'Checked, all fine' }));
    expect(mutations.dismissCheck.mutateAsync).toHaveBeenCalledWith(`unpaid:${ID}`);
  });

  it('mute and unmute', () => {
    render(<ChecksTab onNavigate={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: "Don't reconcile this employee" }));
    expect(mutations.muteReconciliation.mutateAsync).toHaveBeenCalledWith('e1');
    fireEvent.click(screen.getByRole('button', { name: 'Reconcile again' }));
    expect(mutations.unmuteReconciliation.mutateAsync).toHaveBeenCalledWith('e2');
  });

  it('link goes to the payroll month', () => {
    const go = jest.fn();
    render(<ChecksTab onNavigate={go} />);
    fireEvent.click(within(screen.getAllByRole('listitem')[0]).getByRole('button', { name: 'Open' }));
    expect(go).toHaveBeenCalledWith('payroll', '2026-11');
  });

  it('empty state', () => {
    mockData = { items: [], counts: { urgent: 0, normal: 0 }, muted: [] };
    render(<ChecksTab onNavigate={jest.fn()} />);
    expect(screen.getByText('Nothing to check')).toBeInTheDocument();
  });

  it('an accidental dismiss can be undone', async () => {
    render(<ChecksTab onNavigate={jest.fn()} />);
    fireEvent.click(within(screen.getAllByRole('listitem')[0]).getByRole('button', { name: 'Checked, all fine' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(mutations.undismissCheck.mutateAsync).toHaveBeenCalledWith(`unpaid:${ID}`);
  });
});
