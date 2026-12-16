/**
 * Links to our own native app (the Google Play build of eKsięgowy AI).
 *
 * Cross-links to the other MICODE products live in `external-links.ts`; this
 * module is only about installing this product on a device. It is plain data
 * with no browser APIs, so server code (JSON-LD, the web manifest) can use it.
 *
 * Inside the Play app itself no install promo is shown: gate every UI use with
 * `usePlayApp()` from `./play-app`.
 */

import { PLAY_APP_PACKAGE } from './play-app-config';

export type AppLinkLocale = 'pl' | 'en' | 'ru';

/** Public Google Play listing of the Android app. */
export const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${PLAY_APP_PACKAGE}`;

/** Title of the Google Play listing, as published. */
export const PLAY_STORE_LISTING_TITLE = 'eKsięgowy AI: księgowość, KSeF';

/** Developer name shown on the Google Play listing. */
export const PLAY_STORE_PUBLISHER = 'MiCode development';

/**
 * Intrinsic size of Google's official badge artwork (all locales share it).
 * The PNGs in `public/badges/google-play/` are Google's files, unmodified.
 */
export const GOOGLE_PLAY_BADGE_SIZE = { width: 646, height: 250 } as const;

/** Path of the official "Get it on Google Play" badge in the visitor's language. */
export function googlePlayBadgeSrc(locale: AppLinkLocale): string {
  return `/badges/google-play/${locale}.png`;
}

/**
 * Rendered badge width for a given height, keeping Google's aspect ratio (the
 * guidelines forbid stretching the artwork).
 */
export function googlePlayBadgeWidth(height: number): number {
  return Math.round((height * GOOGLE_PLAY_BADGE_SIZE.width) / GOOGLE_PLAY_BADGE_SIZE.height);
}

/** Pure check: the user agent belongs to an Android device. */
export function isAndroidUserAgent(userAgent: string): boolean {
  return /\bAndroid\b/i.test(userAgent);
}
