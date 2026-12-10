import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useReminders } from '../useReminders';
import { apiClient } from '@/lib/api/api-client';
import type { RemindersList } from '@/types/reminders.types';

jest.mock('@/lib/api/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));
const api = apiClient as jest.Mocked<typeof apiClient>;

const LIST: RemindersList = {
  items: [
    {
      key: 'tax:vat:2026-12',
      kind: 'tax',
      title: 'VAT',
      date: '2026-12-25',
      daysUntil: 5,
      urgency: 'soon',
      status: 'open',
      canOptOut: true,
    },
  ],
  hidden: [],
  hints: [],
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spy = jest.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, spy, ...renderHook(() => useReminders('pl'), { wrapper }) };
}

beforeEach(() => {
  jest.resetAllMocks();
  api.get.mockResolvedValue(LIST);
});

describe('useReminders', () => {
  it('loads the list under key [reminders, locale]', async () => {
    const { result, client } = setup();
    await waitFor(() => expect(result.current.data).toEqual(LIST));
    expect(client.getQueryData(['reminders', 'pl'])).toEqual(LIST);
    expect(api.get.mock.calls[0][0]).toContain('locale=pl');
  });

  it('setStatus updates optimistically, URL-encodes the key and invalidates', async () => {
    let resolve!: (v: unknown) => void;
    api.put.mockReturnValue(new Promise((r) => (resolve = r)));
    const { result, spy, client } = setup();
    await waitFor(() => expect(result.current.data).toBeDefined());

    let p!: Promise<unknown>;
    act(() => {
      p = result.current.setStatus('tax:vat:2026-12', 'done');
    });
    await waitFor(() =>
      expect(client.getQueryData<RemindersList>(['reminders', 'pl'])!.items[0].status).toBe('done'),
    );
    expect(api.put).toHaveBeenCalledWith('/api/reminders/items/tax%3Avat%3A2026-12/status', {
      status: 'done',
    });
    await act(async () => {
      resolve({});
      await p;
    });
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: ['reminders'] });
      expect(spy).toHaveBeenCalledWith({ queryKey: ['tax-deadlines-upcoming'] });
    });
  });

  it('setStatus rolls back on error', async () => {
    api.put.mockRejectedValue(new Error('boom'));
    const { result, client } = setup();
    await waitFor(() => expect(result.current.data).toBeDefined());
    api.get.mockResolvedValue(LIST);
    await act(async () => {
      await expect(result.current.setStatus('tax:vat:2026-12', 'done')).rejects.toThrow('boom');
    });
    await waitFor(() =>
      expect(client.getQueryData<RemindersList>(['reminders', 'pl'])!.items[0].status).toBe('open'),
    );
  });

  it('calls the right endpoints for other mutations', async () => {
    api.post.mockResolvedValue({});
    api.put.mockResolvedValue({});
    api.patch.mockResolvedValue({});
    api.delete.mockResolvedValue({});
    const { result } = setup();
    await waitFor(() => expect(result.current.data).toBeDefined());
    await act(async () => {
      await result.current.confirmSuggestion('a:b');
      await result.current.rejectSuggestion('a:b');
      await result.current.setOptOut('vat', true);
      await result.current.dismissHint('not-vat-payer');
      await result.current.addCustom({ title: 'x', date: '2026-12-30' });
      await result.current.updateCustom('7', { title: 'y' });
      await result.current.deleteCustom('7');
    });
    expect(api.post).toHaveBeenCalledWith('/api/reminders/items/a%3Ab/suggestion', { action: 'confirm' });
    expect(api.post).toHaveBeenCalledWith('/api/reminders/items/a%3Ab/suggestion', { action: 'reject' });
    expect(api.put).toHaveBeenCalledWith('/api/reminders/rules/vat/opt-out', { optedOut: true });
    expect(api.post).toHaveBeenCalledWith('/api/reminders/hints/not-vat-payer/dismiss');
    expect(api.post).toHaveBeenCalledWith('/api/reminders/custom', { title: 'x', date: '2026-12-30' });
    expect(api.patch).toHaveBeenCalledWith('/api/reminders/custom/7', { title: 'y' });
    expect(api.delete).toHaveBeenCalledWith('/api/reminders/custom/7');
  });
});
