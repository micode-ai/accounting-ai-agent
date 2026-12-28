'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Info, Loader2, X } from 'lucide-react';
import { useLocale } from '@/contexts/LocaleContext';
import { getSubscription } from '@/lib/api/subscription';
import { detectPlayApp, PLAY_ALT_BILLING_CAPABILITY } from '@/lib/play-app';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = { en: enTranslations, pl: plTranslations, ru: ruTranslations };

/** The Stripe webhook can lag behind the redirect: poll ~30 s for the Pro plan. */
export const PLAY_CHECKOUT_POLL_INTERVAL_MS = 3000;
export const PLAY_CHECKOUT_POLL_ATTEMPTS = 10;

type ReturnState = 'pending' | 'active' | 'delayed' | 'cancel';

/** Reads `billing=alt1&checkout=success|cancel` once and drops `checkout` from the URL. */
function readCheckoutReturn(): 'success' | 'cancel' | null {
  const params = new URLSearchParams(window.location.search);
  if (params.get('billing') !== PLAY_ALT_BILLING_CAPABILITY) return null;
  const checkout = params.get('checkout');
  if (checkout !== 'success' && checkout !== 'cancel') return null;
  // Record the Play launch before touching the URL (in case this effect runs
  // before the root layout's detector), then drop only `checkout` so a reload
  // stays quiet. `source` and `billing` stay for later capability checks.
  detectPlayApp();
  params.delete('checkout');
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
  );
  return checkout;
}

/**
 * Banner shown when Stripe sends the Play app back after an alternative billing
 * checkout (docs/GOOGLE_PLAY_ALT_BILLING.md). On success it refreshes the
 * subscription until the webhook has switched the plan to Pro.
 */
export function PlayCheckoutReturnNotice({ className = 'mx-4 mt-4' }: { className?: string }) {
  const { locale } = useLocale();
  const t = translations[locale].subscription.playApp;
  const queryClient = useQueryClient();
  const [state, setState] = useState<ReturnState | null>(null);
  // The URL is read once per mount; the ref survives StrictMode's effect re-run.
  const returnRef = useRef<'success' | 'cancel' | null | undefined>(undefined);

  useEffect(() => {
    if (returnRef.current === undefined) returnRef.current = readCheckoutReturn();
    const result = returnRef.current;
    if (!result) return undefined;
    if (result === 'cancel') {
      setState('cancel');
      return undefined;
    }

    setState('pending');
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async (attempt: number) => {
      try {
        const subscription = await queryClient.fetchQuery({
          queryKey: ['subscription'],
          queryFn: getSubscription,
          staleTime: 0,
        });
        if (cancelled) return;
        if (subscription.plan === 'pro') {
          queryClient.invalidateQueries({ queryKey: ['subscription-usage'] });
          setState('active');
          return;
        }
      } catch {
        // Transient failure: keep polling until the attempts run out.
      }
      if (cancelled) return;
      if (attempt + 1 >= PLAY_CHECKOUT_POLL_ATTEMPTS) {
        setState('delayed');
        return;
      }
      timer = setTimeout(() => void poll(attempt + 1), PLAY_CHECKOUT_POLL_INTERVAL_MS);
    };

    void poll(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [queryClient]);

  if (!state) return null;

  const isSuccess = state !== 'cancel';
  const message = {
    pending: t.checkoutSuccessPending,
    active: t.checkoutSuccessActive,
    delayed: t.checkoutSuccessDelayed,
    cancel: t.checkoutCancel,
  }[state];

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${className} p-4 rounded-lg border flex items-start gap-3 ${
        isSuccess
          ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'
          : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700'
      }`}
    >
      <div className="flex-shrink-0 mt-0.5">
        {state === 'pending' ? (
          <Loader2 className="w-5 h-5 animate-spin text-green-600" />
        ) : isSuccess ? (
          <CheckCircle2 className="w-5 h-5 text-green-600" />
        ) : (
          <Info className="w-5 h-5 text-gray-500" />
        )}
      </div>
      <div className="flex-1 min-w-0">
        {isSuccess && (
          <p className="text-sm font-semibold text-gray-900 dark:text-white">
            {t.checkoutSuccessTitle}
          </p>
        )}
        <p className="text-sm text-gray-700 dark:text-gray-300">{message}</p>
      </div>
      {state !== 'pending' && (
        <button
          type="button"
          onClick={() => setState(null)}
          className="flex-shrink-0 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-lg"
          aria-label={t.dismiss}
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
