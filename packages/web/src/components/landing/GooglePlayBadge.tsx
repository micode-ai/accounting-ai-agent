'use client';

import { useLocale } from '@/contexts/LocaleContext';
import { usePlayApp } from '@/lib/play-app';
import { PLAY_STORE_URL, googlePlayBadgeSrc, googlePlayBadgeWidth } from '@/lib/app-links';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = { en: enTranslations, pl: plTranslations, ru: ruTranslations };

interface GooglePlayBadgeProps {
  /** Rendered height in CSS px; the width follows Google's aspect ratio. */
  height?: number;
  /** Above-the-fold placements load eagerly, the rest lazily. */
  eager?: boolean;
  /** Classes of the outermost element (the caption wrapper when a caption is set). */
  className?: string;
  /** Optional line shown above the badge (hidden with it in the Play app). */
  caption?: string;
  captionClassName?: string;
}

/**
 * Google's official "Get it on Google Play" badge in the visitor's language,
 * linking to our Play listing. Renders nothing inside the Play app itself.
 */
export function GooglePlayBadge({
  height = 64,
  eager = false,
  className,
  caption,
  captionClassName,
}: GooglePlayBadgeProps) {
  const { locale } = useLocale();
  const playApp = usePlayApp();
  if (playApp) return null;

  const alt = translations[locale].landing.googlePlay.badgeAlt;

  const badge = (
    <a
      href={PLAY_STORE_URL}
      target="_blank"
      rel="noopener"
      className={`inline-block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${caption ? '' : (className ?? '')}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- Google's badge artwork must be shown unmodified; no optimisation pipeline */}
      <img
        src={googlePlayBadgeSrc(locale)}
        alt={alt}
        width={googlePlayBadgeWidth(height)}
        height={height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
      />
    </a>
  );

  if (!caption) return badge;
  return (
    <div className={`flex flex-col items-center gap-2 ${className ?? ''}`}>
      <p className={captionClassName}>{caption}</p>
      {badge}
    </div>
  );
}

/** "Google Play and the Google Play logo are trademarks of Google LLC." */
export function GooglePlayTrademark({ className }: { className?: string }) {
  const { locale } = useLocale();
  const playApp = usePlayApp();
  if (playApp) return null;
  return <p className={className}>{translations[locale].landing.googlePlay.trademark}</p>;
}
