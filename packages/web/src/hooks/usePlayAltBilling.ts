'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocale } from '@/contexts/LocaleContext';
import { ApiError } from '@/lib/api/api-client';
import { createPlayAltBillingIntent, getPlayAltBillingStatus } from '@/lib/api/play-alt-billing';
import {
  buildPlayAltBillingIntentUrl,
  openPlayAltBillingIntent,
  usePlayAltBillingCapable,
  usePlayApp,
} from '@/lib/play-app';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = { en: enTranslations, pl: plTranslations, ru: ruTranslations };

export const PLAY_ALT_BILLING_STATUS_KEY = ['play-alt-billing-status'] as const;

export type PlayAltBillingErrorCode =
  | 'already_subscribed'
  | 'invalid_price'
  | 'unavailable'
  | 'failed';

/** Maps an intent failure to a stable code (HTTP status first, then error code). */
export function playAltBillingErrorCode(error: unknown): PlayAltBillingErrorCode {
  if (error instanceof ApiError) {
    if (error.statusCode === 409 || error.code === 'already_subscribed') return 'already_subscribed';
    if (error.statusCode === 400) return 'invalid_price';
    // 404 disabled: the flag was switched off after the status was cached.
    if (error.statusCode === 503 || error.statusCode === 404) return 'unavailable';
    return 'failed';
  }
  if (error instanceof Error && error.message === 'play_alt_billing_unavailable') return 'unavailable';
  return 'failed';
}

export interface UsePlayAltBillingReturn {
  /** Inside the Google Play app (hydration-safe, false on first render). */
  playApp: boolean;
  /** Purchases go through the native alternative billing bridge. */
  available: boolean;
  /** Play app whose purchase UI must stay hidden (no bridge, disabled, or still checking). */
  purchasesHidden: boolean;
  /** Status request in flight for a capable Play build. */
  isLoading: boolean;
  /** Mints a nonce and opens the native billing activity. */
  startCheckout: (priceId: string) => void;
  pending: boolean;
  errorCode: PlayAltBillingErrorCode | null;
  /** Localized error message for errorCode. */
  error: string | null;
}

export function usePlayAltBilling(): UsePlayAltBillingReturn {
  const { locale } = useLocale();
  const playApp = usePlayApp();
  const capable = usePlayAltBillingCapable();
  const checkStatus = playApp && capable;

  // Only capable Play builds ask; web and older app versions never call it.
  const status = useQuery({
    queryKey: PLAY_ALT_BILLING_STATUS_KEY,
    queryFn: getPlayAltBillingStatus,
    enabled: checkStatus,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const available = checkStatus && status.data?.enabled === true;

  const mutation = useMutation({
    mutationFn: async (priceId: string) => {
      if (!available) throw new Error('play_alt_billing_unavailable');
      const { nonce } = await createPlayAltBillingIntent(priceId);
      return buildPlayAltBillingIntentUrl(nonce);
    },
    onSuccess: (intentUrl) => {
      openPlayAltBillingIntent(intentUrl);
    },
  });

  const errorCode = mutation.error ? playAltBillingErrorCode(mutation.error) : null;
  const messages = translations[locale].subscription.playApp.altBillingErrors;

  return {
    playApp,
    available,
    purchasesHidden: playApp && !available,
    isLoading: checkStatus && status.isPending,
    startCheckout: mutation.mutate,
    pending: mutation.isPending,
    errorCode,
    error: errorCode ? messages[errorCode] : null,
  };
}
