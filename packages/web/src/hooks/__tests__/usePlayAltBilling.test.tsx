import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePlayAltBilling, playAltBillingErrorCode } from '../usePlayAltBilling';
import { ApiError } from '@/lib/api/api-client';
import { createPlayAltBillingIntent, getPlayAltBillingStatus } from '@/lib/api/play-alt-billing';
import { openPlayAltBillingIntent, usePlayAltBillingCapable, usePlayApp } from '@/lib/play-app';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import ru from '@/i18n/locales/ru.json';

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/lib/api/play-alt-billing', () => ({
  getPlayAltBillingStatus: jest.fn(),
  createPlayAltBillingIntent: jest.fn(),
}));
jest.mock('@/lib/play-app', () => ({
  ...jest.requireActual('@/lib/play-app'),
  usePlayApp: jest.fn(),
  usePlayAltBillingCapable: jest.fn(),
  openPlayAltBillingIntent: jest.fn(),
}));

const mockPlayApp = usePlayApp as jest.Mock;
const mockCapable = usePlayAltBillingCapable as jest.Mock;
const mockOpen = openPlayAltBillingIntent as jest.Mock;
const mockStatus = getPlayAltBillingStatus as jest.Mock;
const mockIntent = createPlayAltBillingIntent as jest.Mock;

interface SetupOptions {
  playApp: boolean;
  capable: boolean;
  enabled?: boolean;
  statusError?: Error;
}

function setup({ playApp, capable, enabled, statusError }: SetupOptions) {
  mockPlayApp.mockReturnValue(playApp);
  mockCapable.mockReturnValue(capable);
  if (statusError) mockStatus.mockRejectedValue(statusError);
  else mockStatus.mockResolvedValue({ enabled: enabled ?? false });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => usePlayAltBilling(), { wrapper });
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe('usePlayAltBilling availability', () => {
  it('web browser: available false, nothing hidden, status never requested', async () => {
    const { result } = setup({ playApp: false, capable: false });
    expect(result.current).toMatchObject({ playApp: false, available: false, purchasesHidden: false, isLoading: false });
    await Promise.resolve();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it('Play app without the bridge: purchases hidden, status never requested', async () => {
    const { result } = setup({ playApp: true, capable: false, enabled: true });
    expect(result.current).toMatchObject({ available: false, purchasesHidden: true, isLoading: false });
    await Promise.resolve();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it('capable Play app, backend disabled: purchases hidden', async () => {
    const { result } = setup({ playApp: true, capable: true, enabled: false });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.purchasesHidden).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current).toMatchObject({ available: false, purchasesHidden: true });
    expect(mockStatus).toHaveBeenCalledTimes(1);
  });

  it('capable Play app, backend enabled: available', async () => {
    const { result } = setup({ playApp: true, capable: true, enabled: true });
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current).toMatchObject({ purchasesHidden: false, isLoading: false });
  });

  it('status request failing keeps purchases hidden', async () => {
    const { result } = setup({ playApp: true, capable: true, statusError: new Error('network') });
    // The hook retries once (about 1 s) before giving up.
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 5000 });
    expect(result.current).toMatchObject({ available: false, purchasesHidden: true });
  });
});

describe('usePlayAltBilling startCheckout', () => {
  it('creates an intent and opens the native activity with the encoded nonce', async () => {
    mockIntent.mockResolvedValue({ nonce: 'n+1/=', expiresAt: '2026-12-15T10:10:00Z' });
    const { result } = setup({ playApp: true, capable: true, enabled: true });
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => result.current.startCheckout('price_monthly'));

    await waitFor(() => expect(mockOpen).toHaveBeenCalledTimes(1));
    expect(mockIntent).toHaveBeenCalledWith('price_monthly');
    expect(mockOpen).toHaveBeenCalledWith(
      'intent://alt-billing?nonce=n%2B1%2F%3D#Intent;scheme=eksiegowyai;package=pl.eksiegowyai.twa;end'
    );
    expect(result.current.error).toBeNull();
  });

  it('refuses when not available, without calling the backend', async () => {
    const { result } = setup({ playApp: true, capable: false });
    act(() => result.current.startCheckout('price_monthly'));
    await waitFor(() => expect(result.current.errorCode).toBe('unavailable'));
    expect(mockIntent).not.toHaveBeenCalled();
    expect(mockOpen).not.toHaveBeenCalled();
    expect(result.current.error).toBe(en.subscription.playApp.altBillingErrors.unavailable);
  });

  it.each([
    [409, 'already_subscribed'],
    [400, 'invalid_price'],
    [503, 'unavailable'],
    [500, 'failed'],
  ] as const)('maps HTTP %i to a localized %s message', async (status, code) => {
    mockIntent.mockRejectedValue(new ApiError('ERR', 'x', undefined, status));
    const { result } = setup({ playApp: true, capable: true, enabled: true });
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => result.current.startCheckout('price_monthly'));

    await waitFor(() => expect(result.current.errorCode).toBe(code));
    expect(result.current.error).toBe(en.subscription.playApp.altBillingErrors[code]);
    expect(result.current.pending).toBe(false);
    expect(mockOpen).not.toHaveBeenCalled();
  });
});

describe('playAltBillingErrorCode', () => {
  it('recognizes the backend error code without a status', () => {
    expect(playAltBillingErrorCode(new ApiError('already_subscribed', 'x'))).toBe('already_subscribed');
  });
  it('treats network failures as generic', () => {
    expect(playAltBillingErrorCode(new Error('Request timeout'))).toBe('failed');
  });
});

describe('alt billing translations', () => {
  it('pl and ru have every playApp key that en has', () => {
    const keys = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === 'object' ? keys(v).map((s) => `${k}.${s}`) : [k]
      );
    const enKeys = keys(en.subscription.playApp).sort();
    expect(keys(pl.subscription.playApp).sort()).toEqual(enKeys);
    expect(keys(ru.subscription.playApp).sort()).toEqual(enKeys);
  });
});
