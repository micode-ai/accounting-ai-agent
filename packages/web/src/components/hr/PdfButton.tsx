'use client';

import React, { useState } from 'react';
import { fetchPdf } from '@/lib/api/hr';
import { saveBlob } from './download';

interface Props {
  /** API path of the PDF (payslip or whole month). */
  path: string;
  fileName: string;
  label: string;
  className?: string;
  disabled?: boolean;
  onError: () => void;
}

/** Downloads a PDF from the API with the user's token; busy while fetching. */
export function PdfButton({ path, fileName, label, className, disabled, onError }: Props) {
  const [busy, setBusy] = useState(false);
  const click = async () => {
    setBusy(true);
    try {
      saveBlob(await fetchPdf(path), fileName);
    } catch {
      onError();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={className} disabled={disabled || busy} aria-busy={busy} onClick={() => void click()}>
      {busy ? '…' : label}
    </button>
  );
}

/** "pasek-2026-11-0b9f2c1e.pdf": period and a short record id, never a name. */
export const payslipFileName = (period: string, id: string) => `pasek-${period}-${id.slice(0, 8)}.pdf`;
