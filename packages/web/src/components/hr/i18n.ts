'use client';

import { useLocale } from '@/contexts/LocaleContext';
import { hrApiErrorCode } from '@/lib/api/hr-import';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = { en: enTranslations, pl: plTranslations, ru: ruTranslations };

export type HrT = typeof enTranslations.hr;

/** HR strings of the current locale plus the locale itself. */
export function useHrT(): { t: HrT; locale: 'en' | 'pl' | 'ru' } {
  const { locale } = useLocale();
  const l = (locale in translations ? locale : 'pl') as 'en' | 'pl' | 'ru';
  return { t: translations[l].hr as HrT, locale: l };
}

/** Replaces {name} placeholders. */
export function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** Localized message for an API error code (`ApiError.code` = the body's `error`). */
export function errorText(t: HrT, error: unknown): string {
  const code = hrApiErrorCode(error) ?? (error as { code?: string })?.code;
  return (code && (t.errors as Record<string, string>)[code]) || t.errors.generic;
}
