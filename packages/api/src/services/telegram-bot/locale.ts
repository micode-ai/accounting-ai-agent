import type { Locale } from '../../i18n';

/** Maps a Telegram `language_code` to a supported locale (default pl). */
export function resolveLocale(languageCode: string | undefined): Locale {
  const lang = languageCode ?? 'pl';
  if (lang.startsWith('ru')) return 'ru';
  if (lang.startsWith('en')) return 'en';
  return 'pl';
}
