'use client';

import { useEffect, useState } from 'react';
import { PLAY_APP_PACKAGE } from './play-app-config';

/**
 * Detects the Google Play build of the app (Trusted Web Activity).
 *
 * Google Play does not allow selling digital subscriptions through our own
 * processor (Stripe) unless the app is enrolled in Google's EEA alternative
 * billing programme and integrates the native Play Billing APIs. Without that,
 * the Play build shows no prices, checkout, billing portal or upgrade CTAs
 * (see docs/GOOGLE_PLAY.md). The Stripe billing portal stays hidden in the
 * Play app in every case.
 *
 * The TWA opens `/chat?source=twa` and Chrome sets `document.referrer` to
 * `android-app://<package>`. A TWA shares cookies and storage with the Chrome
 * browser on the device, so the flag lives in sessionStorage (one TWA session)
 * and never leaks into regular Chrome tabs.
 *
 * App builds with the native alternative billing bridge (versionCode 2+) start
 * at `/chat?source=twa&billing=alt1`. That capability is stored next to the
 * play flag (sessionStorage, same reason). The web sells in the Play app only
 * when the capability is present and the backend says alternative billing is
 * enabled (see docs/GOOGLE_PLAY_ALT_BILLING.md and usePlayAltBilling).
 */

export { PLAY_APP_PACKAGE };
const STORAGE_KEY = 'eka:play-app';
const BILLING_STORAGE_KEY = 'eka:play-billing';
/** Capability value of the alternative billing bridge in the start URL. */
export const PLAY_ALT_BILLING_CAPABILITY = 'alt1';

/** Pure check of a launch URL search string and referrer. */
export function isPlayAppLaunch(search: string, referrer: string): boolean {
  if (new URLSearchParams(search).get('source') === 'twa') return true;
  return referrer.startsWith(`android-app://${PLAY_APP_PACKAGE}`);
}

/** Pure check: a Play app launch from a build with the alt billing bridge. */
export function isPlayAltBillingLaunch(search: string, referrer: string): boolean {
  return (
    isPlayAppLaunch(search, referrer) &&
    new URLSearchParams(search).get('billing') === PLAY_ALT_BILLING_CAPABILITY
  );
}

/** Records a TWA launch for this session. Safe to call on every page load. */
export function detectPlayApp(): void {
  if (typeof window === 'undefined') return;
  try {
    const { search } = window.location;
    if (isPlayAppLaunch(search, document.referrer)) {
      window.sessionStorage.setItem(STORAGE_KEY, '1');
    }
    if (isPlayAltBillingLaunch(search, document.referrer)) {
      window.sessionStorage.setItem(BILLING_STORAGE_KEY, PLAY_ALT_BILLING_CAPABILITY);
    }
  } catch {
    // Storage unavailable (private mode quota): fall through, flag stays unset.
  }
}

/** True inside the Google Play app. False on the server and in browsers. */
export function isPlayApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    // Re-check the launch too: the first render can run before PlayAppDetector.
    return (
      window.sessionStorage.getItem(STORAGE_KEY) === '1' ||
      isPlayAppLaunch(window.location.search, document.referrer)
    );
  } catch {
    return false;
  }
}

/**
 * True inside a Play app build that has the native alternative billing bridge.
 * Says nothing about whether billing is enabled server-side.
 */
export function isPlayAltBillingCapable(): boolean {
  if (!isPlayApp()) return false;
  try {
    return (
      window.sessionStorage.getItem(BILLING_STORAGE_KEY) === PLAY_ALT_BILLING_CAPABILITY ||
      isPlayAltBillingLaunch(window.location.search, document.referrer)
    );
  } catch {
    return false;
  }
}

/** Intent URL that opens the native alternative billing activity. */
export function buildPlayAltBillingIntentUrl(nonce: string): string {
  return (
    `intent://alt-billing?nonce=${encodeURIComponent(nonce)}` +
    `#Intent;scheme=eksiegowyai;package=${PLAY_APP_PACKAGE};end`
  );
}

/** Opens the native billing activity (a navigation, so it needs a user tap). */
export function openPlayAltBillingIntent(intentUrl: string): void {
  window.location.href = intentUrl;
}

/** Hydration-safe hook: false during SSR and the first client render. */
export function usePlayAltBillingCapable(): boolean {
  const [capable, setCapable] = useState(false);
  useEffect(() => {
    detectPlayApp();
    setCapable(isPlayAltBillingCapable());
  }, []);
  return capable;
}

/** Hydration-safe hook: false during SSR and the first client render. */
export function usePlayApp(): boolean {
  const [playApp, setPlayApp] = useState(false);
  useEffect(() => {
    detectPlayApp();
    setPlayApp(isPlayApp());
  }, []);
  return playApp;
}

/** Mounted once in the root layout so the flag is set on the launch page. */
export function PlayAppDetector() {
  useEffect(() => {
    detectPlayApp();
  }, []);
  return null;
}
