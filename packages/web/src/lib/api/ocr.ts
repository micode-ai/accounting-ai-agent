import axios from 'axios';
import { API_URL } from '@/lib/config';

export type OcrLocale = 'pl' | 'en' | 'ru';

const getAuthHeaders = () => ({
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

export interface ReceiptUploadResult {
  ocrId: string;
  messageId: string;
  markdown: string;
}

export interface ReceiptActionBody {
  conversationId: string;
  messageId: string;
  locale?: OcrLocale;
}

export const uploadReceipt = async (
  conversationId: string,
  blob: Blob,
  locale: OcrLocale
): Promise<ReceiptUploadResult> => {
  const form = new FormData();
  form.append('image', blob, 'receipt.jpg');
  form.append('conversationId', conversationId);
  form.append('locale', locale);
  const response = await axios.post(`${API_URL}/api/ocr/receipt`, form, {
    headers: getAuthHeaders(),
  });
  return response.data.data;
};

export const addReceiptExpense = async (
  ocrId: string,
  body: ReceiptActionBody
): Promise<{ markdown: string }> => {
  const response = await axios.post(`${API_URL}/api/ocr/receipt/${ocrId}/expense`, body, {
    headers: getAuthHeaders(),
  });
  return response.data.data;
};

export const cancelReceipt = async (ocrId: string, body: ReceiptActionBody): Promise<void> => {
  await axios.post(`${API_URL}/api/ocr/receipt/${ocrId}/cancel`, body, {
    headers: getAuthHeaders(),
  });
};

/** HTTP status of an axios error, if any. */
export function getErrorStatus(err: unknown): number | undefined {
  return axios.isAxiosError(err) ? err.response?.status : undefined;
}

/** The API's localized `message` when present, otherwise the fallback. */
export function getApiErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const message = (err.response?.data as { message?: string } | undefined)?.message;
    if (message) return message;
  }
  return fallback;
}
