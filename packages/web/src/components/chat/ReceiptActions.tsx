'use client';

import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  addReceiptExpense,
  cancelReceipt,
  getApiErrorMessage,
  getErrorStatus,
  type OcrLocale,
} from '@/lib/api/ocr';

export interface ReceiptTranslations {
  addExpense: string;
  cancel: string;
  expired: string;
  error: string;
}

interface ReceiptActionsProps {
  ocrId: string;
  messageId: string;
  conversationId: string;
  locale: OcrLocale;
  translations: ReceiptTranslations;
}

export function ReceiptActions({
  ocrId,
  messageId,
  conversationId,
  locale,
  translations,
}: ReceiptActionsProps) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: typeof addReceiptExpense | typeof cancelReceipt) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action(ocrId, { conversationId, messageId, locale });
    } catch (err) {
      const status = getErrorStatus(err);
      if (status === 404) {
        setExpired(true);
      } else if (status !== 409) {
        // 409 not_pending is benign: the card was already resolved, just refetch.
        setError(getApiErrorMessage(err, translations.error));
        setBusy(false);
        return;
      }
    }
    await queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
    // Keep buttons disabled: the refetched card is no longer pending.
  };

  if (expired) {
    return <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">{translations.expired}</p>;
  }

  return (
    <div className="mt-2">
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => run(addReceiptExpense)}
          className="px-3 py-1.5 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {translations.addExpense}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(cancelReceipt)}
          className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {translations.cancel}
        </button>
      </div>
      {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
