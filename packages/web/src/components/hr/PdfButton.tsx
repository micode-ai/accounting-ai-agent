'use client';

import React, { useState } from 'react';
import { fetchPdf } from '@/lib/api/hr';
import { saveBlob } from './download';
import { errorText, type HrT } from './i18n';

interface Props {
  /** API path of the PDF (payslip or whole month). */
  path: string;
  fileName: string;
  label: string;
  /** Accessible name: tells rows apart for screen readers ("Download PDF: Anna Nowak"). */
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  onError: (error: unknown) => void;
  /** Called when a download starts (e.g. to clear a previous error). */
  onStart?: () => void;
}

/** Downloads a PDF from the API with the user's token; busy while fetching. */
export function PdfButton({ path, fileName, label, ariaLabel, className, disabled, onError, onStart }: Props) {
  const [busy, setBusy] = useState(false);
  const click = async () => {
    onStart?.();
    setBusy(true);
    try {
      saveBlob(await fetchPdf(path), fileName);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={className} disabled={disabled || busy} aria-busy={busy} aria-label={ariaLabel} onClick={() => void click()}>
      {busy ? '…' : label}
    </button>
  );
}

/** "pasek-2026-11-0b9f2c1e.pdf": period and a short record id, never a name. */
export const payslipFileName = (period: string, id: string) => `pasek-${period}-${id.slice(0, 8)}.pdf`;

/** The API's reason (empty month, not found) when it sent one, otherwise "could not download". */
export function pdfErrorText(t: HrT, error: unknown): string {
  const text = errorText(t, error);
  return text === t.errors.generic ? t.payslip.failed : text;
}
