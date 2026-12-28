import type { Num } from '@/types/hr.types';

const LOCALES = { en: 'en-US', pl: 'pl-PL', ru: 'ru-RU' } as const;

/** Decimal from the API (string) as a number; null stays null. */
export function num(v: Num | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Amount with two decimals in the user's locale; null → the caller's "not in the file" text. */
export function formatPln(v: Num | undefined, locale: keyof typeof LOCALES, missing = '—'): string {
  const n = num(v);
  if (n === null) return missing;
  return new Intl.NumberFormat(LOCALES[locale], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
