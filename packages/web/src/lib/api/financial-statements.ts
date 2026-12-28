import axios from 'axios';
import { API_URL } from '@/lib/config';

const getAuthHeaders = () => ({
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

export interface StatementSummary {
  id: string;
  kind: 'annual' | 'interim';
  fiscalYear: number;
  periodFrom: string;
  periodTo: string;
  variant: string;
  companyName: string | null;
  nip: string | null;
  metrics: Record<string, unknown>;
  warnings: unknown[];
  replaced: boolean;
}

export const uploadFinancialStatement = async (
  file: File,
  locale: string
): Promise<StatementSummary> => {
  const form = new FormData();
  // locale first: multer parses fields in order and stops at a rejected file,
  // so file errors (invalid_file, file_too_large) still see the UI language.
  form.append('locale', locale);
  form.append('file', file);
  const response = await axios.post(`${API_URL}/api/financial-statements/upload`, form, {
    headers: getAuthHeaders(),
  });
  return response.data.data;
};
