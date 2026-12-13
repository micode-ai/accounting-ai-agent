import axios from 'axios';
import { API_URL } from '@/lib/config';

const getAuthHeaders = () => ({
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

export type HrImportKind = 'employees' | 'contracts' | 'payroll';

export interface HrImportResult {
  importId: string;
  kind: HrImportKind;
  status: 'applied' | 'needs_confirmation';
}

/** Uploads a wFirma HR export (employees, Umowy, Listy płac → Pozycje); 422 not_hr_file when it is something else. */
export const uploadHrImport = async (file: File, locale: string): Promise<HrImportResult> => {
  const form = new FormData();
  form.append('locale', locale);
  form.append('file', file);
  const response = await axios.post(`${API_URL}/api/hr/import`, form, { headers: getAuthHeaders() });
  return response.data.data;
};

/** Error code of a failed HR API call (`{ error }` body), if any. */
export function hrApiErrorCode(err: unknown): string | null {
  if (axios.isAxiosError(err) || (err as { isAxiosError?: boolean })?.isAxiosError) {
    const code = (err as { response?: { data?: { error?: unknown } } }).response?.data?.error;
    return typeof code === 'string' ? code : null;
  }
  return null;
}
