'use client';

import React, { useState } from 'react';
import { FileDown } from 'lucide-react';
import { PdfButton, payslipFileName } from '@/components/hr/PdfButton';
import { API_ENDPOINTS } from '@/lib/api/endpoints';
import type { ChatPayslipAttachment } from '@/hooks/useChat';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

type Locale = 'pl' | 'en' | 'ru';
const translations = { en: enTranslations, pl: plTranslations, ru: ruTranslations };

interface Props {
  attachments: ChatPayslipAttachment[];
  locale: Locale;
}

/** Download buttons for payslips the assistant attached; the API checks access again on every download. */
export function ChatPayslips({ attachments, locale }: Props) {
  const t = (translations[locale] ?? translations.en).chat.payslips;
  const [error, setError] = useState<string | null>(null);
  if (attachments.length === 0) return null;

  const onError = (e: unknown) => {
    const status = (e as { statusCode?: number })?.statusCode;
    // A member opening an admin's shared answer is not allowed to see that payslip.
    setError(status === 403 || status === 404 ? t.unavailable : t.failed);
  };

  // Two contracts in one month give two payslips of the same period: number them ("1/2", "2/2").
  const perPeriod = new Map<string, number>();
  attachments.forEach(a => a.kind === 'record' && perPeriod.set(a.period, (perPeriod.get(a.period) ?? 0) + 1));
  const seen = new Map<string, number>();

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {attachments.map(a => {
          const isMonth = a.kind === 'month';
          const base = (isMonth ? t.month : t.record).replace('{period}', a.period);
          const total = isMonth ? 1 : perPeriod.get(a.period) ?? 1;
          const index = isMonth ? 1 : (seen.get(a.period) ?? 0) + 1;
          if (!isMonth) seen.set(a.period, index);
          const label = total > 1 ? `${base} ${index}/${total}` : base;
          return (
            <span key={isMonth ? `m-${a.period}` : a.recordId} className="inline-flex items-center gap-1">
              <FileDown className="w-4 h-4 text-blue-500 dark:text-blue-400" aria-hidden="true" />
              <PdfButton
                path={isMonth ? API_ENDPOINTS.HR.PAYSLIPS_MONTH(a.period) : API_ENDPOINTS.HR.PAYSLIP(a.recordId)}
                fileName={isMonth ? `paski-${a.period}.pdf` : payslipFileName(a.period, a.recordId)}
                label={label}
                className="text-sm font-medium text-blue-600 hover:underline disabled:opacity-60 dark:text-blue-400"
                onError={onError}
                onStart={() => setError(null)}
              />
            </span>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
