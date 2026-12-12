import axios from 'axios';
import { API_URL } from '@/lib/config';

const getAuthHeaders = () => ({
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

export interface StatementSummary {
  id: string;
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
  form.append('file', file);
  form.append('locale', locale);
  const response = await axios.post(`${API_URL}/api/financial-statements/upload`, form, {
    headers: getAuthHeaders(),
  });
  return response.data.data;
};
