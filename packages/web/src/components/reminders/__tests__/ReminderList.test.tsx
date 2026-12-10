import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReminderList } from '../ReminderList';
import type { ReminderItem, RemindersList } from '@/types/reminders.types';

const actions = {
  setStatus: jest.fn().mockResolvedValue(undefined),
  confirmSuggestion: jest.fn().mockResolvedValue(undefined),
  rejectSuggestion: jest.fn().mockResolvedValue(undefined),
  setOptOut: jest.fn().mockResolvedValue(undefined),
  dismissHint: jest.fn().mockResolvedValue(undefined),
  addCustom: jest.fn().mockResolvedValue(undefined),
  updateCustom: jest.fn().mockResolvedValue(undefined),
  deleteCustom: jest.fn().mockResolvedValue(undefined),
};
let mockData: RemindersList | undefined;
let mockLoading = false;

jest.mock('@/hooks/useReminders', () => ({
  useReminders: () => ({ data: mockData, isLoading: mockLoading, ...actions }),
}));

const item = (o: Partial<ReminderItem>): ReminderItem => ({
  key: 'k',
  kind: 'tax',
  ruleGroup: 'cit',
  title: 'Item',
  date: '2026-12-20',
  daysUntil: 5,
  urgency: 'normal',
  status: 'open',
  canOptOut: true,
  ...o,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockLoading = false;
  mockData = { items: [], hidden: [], hints: [] };
});

describe('ReminderList', () => {
  it('renders statuses and sections', () => {
    mockData = {
      hidden: [],
      hints: [],
      items: [
        item({ key: 'a', title: 'Open one' }),
        item({ key: 'b', title: 'Done one', status: 'done' }),
        item({
          key: 'c',
          title: 'Paid one',
          status: 'paid',
          evidence: { accountId: '1', externalId: 'x', amount: '100', currency: 'PLN', date: '2026-12-01', text: 'ZUS' },
        }),
        item({ key: 'd', title: 'Sugg one', status: 'suggested' }),
      ],
    };
    render(<ReminderList locale="en" />);
    expect(screen.getByText('Open one')).toBeInTheDocument();
    expect(screen.getByText('Sugg one')).toBeInTheDocument();
    expect(screen.getByText(/Looks like a payment of Sugg one/)).toBeInTheDocument();
    expect(screen.queryByText('Done one')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Done \(2\)/ }));
    expect(screen.getByText('Done one')).toBeInTheDocument();
    expect(screen.getByText('Paid one')).toBeInTheDocument();
    expect(screen.getByText('Paid ✓')).toBeInTheDocument();
  });

  it('shows payment evidence when the paid badge is tapped', () => {
    mockData = {
      hidden: [],
      hints: [],
      items: [
        item({
          key: 'c',
          title: 'Paid one',
          status: 'paid',
          evidence: { accountId: '1', externalId: 'x', amount: '100', currency: 'PLN', date: '2026-12-01', text: 'ZUS' },
        }),
      ],
    };
    render(<ReminderList locale="en" />);
    fireEvent.click(screen.getByRole('button', { name: /Done \(1\)/ }));
    expect(screen.queryByText(/Payment 2026-12-01/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Paid ✓'));
    expect(screen.getByText('Payment 2026-12-01: 100 PLN — ZUS')).toBeInTheDocument();
  });

  it('checkbox calls setStatus with the right value, also for paid', () => {
    mockData = {
      hidden: [],
      hints: [],
      items: [item({ key: 'a', title: 'Open one' }), item({ key: 'p', title: 'Paid one', status: 'paid' })],
    };
    render(<ReminderList locale="en" />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Open one as done' }));
    expect(actions.setStatus).toHaveBeenCalledWith('a', 'done');
    fireEvent.click(screen.getByRole('button', { name: /Done \(1\)/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Paid one as not done' }));
    expect(actions.setStatus).toHaveBeenCalledWith('p', 'open');
  });

  it('opt-out menu only for tax items and requires confirmation', async () => {
    mockData = {
      hidden: [],
      hints: [],
      items: [
        item({ key: 't', title: 'Tax one', ruleGroup: 'cit' }),
        item({ key: 'c', title: 'Custom one', kind: 'custom', customId: 'c1', canOptOut: false }),
        item({ key: 'w', title: 'Term one', kind: 'wfirma_term', canOptOut: false }),
      ],
    };
    render(<ReminderList locale="en" />);
    expect(screen.queryByRole('button', { name: 'More actions for Term one' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Custom one' }));
    expect(screen.queryByText('Not applicable to me')).not.toBeInTheDocument();
    expect(screen.getByText('Edit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Custom one' }));

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Tax one' }));
    fireEvent.click(screen.getByText('Not applicable to me'));
    expect(actions.setOptOut).not.toHaveBeenCalled();
    expect(screen.getByText('Hides all future CIT reminders')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(actions.setOptOut).toHaveBeenCalledWith('cit', true));
  });

  it('custom delete uses inline confirm', async () => {
    mockData = {
      hidden: [],
      hints: [],
      items: [item({ key: 'c', title: 'Custom one', kind: 'custom', customId: 'c1', canOptOut: false })],
    };
    render(<ReminderList locale="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Custom one' }));
    fireEvent.click(screen.getByText('Delete'));
    expect(actions.deleteCustom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(actions.deleteCustom).toHaveBeenCalledWith('c1'));
  });

  // A monthly reminder anchored on 2026-05-20, shown as its 2026-12-20 occurrence
  const monthly = () =>
    item({
      key: 'custom:c1:2026-12-20',
      title: 'Custom one',
      kind: 'custom',
      customId: 'c1',
      customDate: '2026-05-20',
      repeat: 'monthly',
      canOptOut: false,
    });
  const openEdit = () => {
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Custom one' }));
    fireEvent.click(screen.getByText('Edit'));
  };

  it('editing a custom reminder seeds the stored anchor and does not send an unchanged date', async () => {
    mockData = { hidden: [], hints: [], items: [monthly()] };
    render(<ReminderList locale="en" />);
    openEdit();
    const title = screen.getByLabelText('Title') as HTMLInputElement;
    expect(title.value).toBe('Custom one');
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2026-05-20');
    fireEvent.change(title, { target: { value: ' Renamed ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(actions.updateCustom).toHaveBeenCalled());
    const [id, patch] = actions.updateCustom.mock.calls[0];
    expect(id).toBe('c1');
    expect(patch).toMatchObject({ title: 'Renamed', repeat: 'monthly' });
    expect(patch).not.toHaveProperty('date');
  });

  it('editing a custom reminder sends the date when the user changed it', async () => {
    mockData = { hidden: [], hints: [], items: [monthly()] };
    render(<ReminderList locale="en" />);
    openEdit();
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-06-03' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(actions.updateCustom).toHaveBeenCalledWith('c1', expect.objectContaining({ date: '2026-06-03' })),
    );
  });

  it('forms rendered at the same time get distinct input ids', () => {
    mockData = { hidden: [], hints: [], items: [monthly()] };
    render(<ReminderList locale="en" />);
    openEdit();
    fireEvent.click(screen.getByRole('button', { name: /Reminder/ }));
    const titles = screen.getAllByLabelText('Title');
    expect(titles).toHaveLength(2);
    expect(titles[0].id).toBeTruthy();
    expect(titles[0].id).not.toBe(titles[1].id);
    expect(screen.getAllByLabelText('Date')).toHaveLength(2);
  });

  it('suggestion Confirm / Not this call the right functions', () => {
    mockData = { hidden: [], hints: [], items: [item({ key: 's', title: 'Sugg', status: 'suggested' })] };
    render(<ReminderList locale="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(actions.confirmSuggestion).toHaveBeenCalledWith('s');
    fireEvent.click(screen.getByRole('button', { name: 'Not this' }));
    expect(actions.rejectSuggestion).toHaveBeenCalledWith('s');
  });

  it('add form validates and calls addCustom with trimmed title', async () => {
    render(<ReminderList locale="en" />);
    fireEvent.click(screen.getByRole('button', { name: /Reminder/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Title is required')).toBeInTheDocument();
    expect(actions.addCustom).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '  Pay rent  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Date is required')).toBeInTheDocument();
    expect(actions.addCustom).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-12-31' } });
    fireEvent.click(screen.getByLabelText('Repeat monthly'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(actions.addCustom).toHaveBeenCalledWith({ title: 'Pay rent', date: '2026-12-31', repeat: 'monthly' }),
    );
  });

  it('compact shows at most 5 open items and a Done toggle', () => {
    mockData = {
      hidden: [],
      hints: [],
      items: [
        ...Array.from({ length: 7 }, (_, i) => item({ key: `o${i}`, title: `Open ${i}` })),
        item({ key: 'd', title: 'Finished', status: 'done' }),
      ],
    };
    render(<ReminderList locale="en" compact />);
    expect(screen.getAllByRole('checkbox', { name: /as done/ })).toHaveLength(5);
    expect(screen.queryByText('Open 5')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Done \(1\)/ })).toBeInTheDocument();
  });

  it('non-compact shows all open items', () => {
    mockData = {
      hidden: [],
      hints: [],
      items: Array.from({ length: 7 }, (_, i) => item({ key: `o${i}`, title: `Open ${i}` })),
    };
    render(<ReminderList locale="en" />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(7);
  });

  it('title is plain text, not a button, without onAsk', () => {
    mockData = { hidden: [], hints: [], items: [item({ key: 'a', title: 'CIT-8' })] };
    render(<ReminderList locale="en" />);
    expect(screen.getByText('CIT-8').tagName).toBe('SPAN');
    expect(screen.queryByRole('button', { name: 'CIT-8' })).not.toBeInTheDocument();
  });

  it('title click calls onAsk with the prompt', () => {
    mockData = { hidden: [], hints: [], items: [item({ key: 'a', title: 'CIT-8', daysUntil: -3, urgency: 'overdue' })] };
    const onAsk = jest.fn();
    render(<ReminderList locale="en" onAsk={onAsk} />);
    fireEvent.click(screen.getByText('CIT-8'));
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('CIT-8'));
    expect(onAsk.mock.calls[0][0]).toContain('3 days');
  });

  it('hidden groups can be shown again', () => {
    mockData = { items: [], hints: [], hidden: [{ ruleGroup: 'cit', label: 'CIT' }, { ruleGroup: 'zus', label: 'ZUS' }] };
    render(<ReminderList locale="en" />);
    expect(screen.getByText(/Hidden:/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show ZUS reminders' }));
    expect(actions.setOptOut).toHaveBeenCalledWith('zus', false);
  });

  it('VAT hint buttons', async () => {
    mockData = { items: [], hidden: [], hints: [{ key: 'not-vat-payer' }] };
    render(<ReminderList locale="en" />);
    expect(screen.getByText(/not a VAT payer/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide VAT' }));
    await waitFor(() => expect(actions.dismissHint).toHaveBeenCalledWith('not-vat-payer'));
    expect(actions.setOptOut).toHaveBeenCalledWith('vat-7', true);
    expect(actions.setOptOut).toHaveBeenCalledWith('vat-ue', true);
    // the hint is dismissed only after both opt-outs
    const dismissOrder = actions.dismissHint.mock.invocationCallOrder[0];
    for (const order of actions.setOptOut.mock.invocationCallOrder) expect(order).toBeLessThan(dismissOrder);
    actions.dismissHint.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(actions.dismissHint).toHaveBeenCalledWith('not-vat-payer'));
  });

  it('shows skeleton while loading', () => {
    mockLoading = true;
    mockData = undefined;
    const { container } = render(<ReminderList locale="en" />);
    expect(container.querySelector('.animate-pulse')).toBeInTheDocument();
  });

  it('shows an inline error when a mutation fails', async () => {
    actions.setStatus.mockRejectedValueOnce(new Error('x'));
    mockData = { hidden: [], hints: [], items: [item({ key: 'a', title: 'Open one' })] };
    render(<ReminderList locale="en" />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
  });
});
