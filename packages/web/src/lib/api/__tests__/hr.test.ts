import { apiClient } from '../api-client';
import * as hr from '../hr';

jest.mock('../api-client', () => ({
  apiClient: { get: jest.fn().mockResolvedValue({}), post: jest.fn().mockResolvedValue({}), put: jest.fn().mockResolvedValue({}), patch: jest.fn().mockResolvedValue({}), delete: jest.fn().mockResolvedValue({}), getBlob: jest.fn().mockResolvedValue(new Blob(['%PDF'])) },
}));

const NO_RETRY = { retries: 0 };

describe('HR API client', () => {
  beforeEach(() => jest.clearAllMocks());

  it('HR writes are never retried (a 409 shows at once; a timed-out batch is not sent twice)', async () => {
    await hr.savePayrollBatch('2026-12', [{ contractId: 'c1' }]);
    await hr.previewPayrollMonth('2026-12');
    await hr.markPayrollPaid('p1', true);
    await hr.deletePayroll('p1');
    await hr.createEmployee({});
    await hr.updateContract('c1', {});
    await hr.deleteAbsence('a1');
    await hr.confirmHrImport('i1', {});
    for (const m of ['post', 'put', 'patch'] as const) {
      for (const call of (apiClient[m] as jest.Mock).mock.calls) expect(call[2]).toEqual(NO_RETRY);
    }
    for (const call of (apiClient.delete as jest.Mock).mock.calls) expect(call[1]).toEqual(NO_RETRY);
    expect((apiClient.post as jest.Mock).mock.calls.length).toBeGreaterThan(0);
  });

  it('PDFs go through the client (token refresh, error codes), never retried', async () => {
    await hr.fetchPdf('/api/hr/payroll/payslips.pdf?period=2026-11');
    expect(apiClient.getBlob).toHaveBeenCalledWith('/api/hr/payroll/payslips.pdf?period=2026-11', NO_RETRY);
  });

  it('all employees: pages through more than 100 (pickers must offer everyone)', async () => {
    const page = (n: number, from: number) => ({ data: Array.from({ length: n }, (_, i) => ({ id: String(from + i) })), total: 230 });
    (apiClient.get as jest.Mock)
      .mockResolvedValueOnce(page(100, 0)).mockResolvedValueOnce(page(100, 100)).mockResolvedValueOnce(page(30, 200));
    const r = await hr.fetchEmployees({ all: true });
    expect(r.data).toHaveLength(230);
    expect(r.total).toBe(230);
    const urls = (apiClient.get as jest.Mock).mock.calls.map((c) => c[0]);
    expect(urls[1]).toContain('offset=100');
    expect(urls[2]).toContain('offset=200');
    expect(urls[0]).not.toContain('all=');
  });
});
