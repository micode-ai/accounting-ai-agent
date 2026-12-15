import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  PlayCheckoutReturnNotice,
  PLAY_CHECKOUT_POLL_ATTEMPTS,
  PLAY_CHECKOUT_POLL_INTERVAL_MS,
} from '../PlayCheckoutReturnNotice';
import { getSubscription } from '@/lib/api/subscription';
import en from '@/i18n/locales/en.json';

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/lib/api/subscription', () => ({ getSubscription: jest.fn() }));

const mockGetSubscription = getSubscription as jest.Mock;
const t = en.subscription.playApp;

function renderAt(url: string) {
  window.history.replaceState({}, '', url);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PlayCheckoutReturnNotice />
    </QueryClientProvider>
  );
  return client;
}

/** Lets pending promises (fetchQuery) settle under fake timers. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  sessionStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('PlayCheckoutReturnNotice', () => {
  it('renders nothing without an alt billing checkout return', async () => {
    renderAt('/chat?checkout=success');
    await flush();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(mockGetSubscription).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?checkout=success');
  });

  it('on success polls the subscription until it is Pro, then confirms', async () => {
    mockGetSubscription
      .mockResolvedValueOnce({ plan: 'free' })
      .mockResolvedValueOnce({ plan: 'free' })
      .mockResolvedValue({ plan: 'pro' });
    const client = renderAt('/chat?source=twa&billing=alt1&checkout=success');
    await flush();

    expect(screen.getByText(t.checkoutSuccessTitle)).toBeInTheDocument();
    expect(screen.getByText(t.checkoutSuccessPending)).toBeInTheDocument();
    // Only `checkout` is dropped; the Play capability params stay.
    expect(window.location.search).toBe('?source=twa&billing=alt1');
    expect(sessionStorage.getItem('eka:play-billing')).toBe('alt1');

    for (let i = 0; i < 2; i++) {
      await act(async () => {
        jest.advanceTimersByTime(PLAY_CHECKOUT_POLL_INTERVAL_MS);
      });
      await flush();
    }

    expect(screen.getByText(t.checkoutSuccessActive)).toBeInTheDocument();
    expect(mockGetSubscription).toHaveBeenCalledTimes(3);
    expect(client.getQueryData(['subscription'])).toEqual({ plan: 'pro' });
  });

  it('stops after ~30 s and says the plan will update shortly', async () => {
    mockGetSubscription.mockResolvedValue({ plan: 'free' });
    renderAt('/chat?source=twa&billing=alt1&checkout=success');
    await flush();

    for (let i = 0; i < PLAY_CHECKOUT_POLL_ATTEMPTS + 2; i++) {
      await act(async () => {
        jest.advanceTimersByTime(PLAY_CHECKOUT_POLL_INTERVAL_MS);
      });
      await flush();
    }

    expect(screen.getByText(t.checkoutSuccessDelayed)).toBeInTheDocument();
    expect(mockGetSubscription).toHaveBeenCalledTimes(PLAY_CHECKOUT_POLL_ATTEMPTS);
  });

  it('keeps polling through transient errors', async () => {
    mockGetSubscription.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ plan: 'pro' });
    renderAt('/chat?source=twa&billing=alt1&checkout=success');
    await flush();
    await act(async () => {
      jest.advanceTimersByTime(PLAY_CHECKOUT_POLL_INTERVAL_MS);
    });
    await flush();
    expect(screen.getByText(t.checkoutSuccessActive)).toBeInTheDocument();
  });

  it('on cancel shows a neutral message and does not poll', async () => {
    renderAt('/pricing?source=twa&billing=alt1&checkout=cancel');
    await flush();
    expect(screen.getByText(t.checkoutCancel)).toBeInTheDocument();
    expect(screen.queryByText(t.checkoutSuccessTitle)).not.toBeInTheDocument();
    expect(mockGetSubscription).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?source=twa&billing=alt1');
  });
});
