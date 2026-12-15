'use client';

import { useEffect, useState } from 'react';
import { PLAY_APP_PACKAGE } from './play-app-config';

/**
 * Detects the Google Play build of the app (Trusted Web Activity).
 *
 * Google Play does not allow selling digital subscriptions through our own
 * processor (Stripe) unless the app is enrolled in Google's EEA alternative
 * billing programme and integrates the native Play Billing APIs. Until that is
 * done, the Play build shows no prices, checkout, billing portal or upgrade
 * CTAs (see docs/GOOGLE_PLAY.md).
 *
 * The TWA opens `/chat?source=twa` and Chrome sets `document.referrer` to
 * `android-app://<package>`. A TWA shares cookies and storage with the Chrome
 * browser on the device, so the flag lives in sessionStorage (one TWA session)
 * and never leaks into regular Chrome tabs.
 */

export { PLAY_APP_PACKAGE };
const STORAGE_KEY = 'eka:play-app';

/** Pure check of a launch URL search string and referrer. */
export function isPlayAppLaunch(search: string, referrer: string): boolean {
  if (new URLSearchParams(search).get('source') === 'twa') return true;
  return referrer.startsWith(`android-app://${PLAY_APP_PACKAGE}`);
}

/** Records a TWA launch for this session. Safe to call on every page load. */
export function detectPlayApp(): void {
  if (typeof window === 'undefined') return;
  try {
    if (isPlayAppLaunch(window.location.search, document.referrer)) {
      window.sessionStorage.setItem(STORAGE_KEY, '1');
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
