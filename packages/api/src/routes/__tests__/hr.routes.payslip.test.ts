import express from 'express';
import request from 'supertest';
import { HrAdminOnlyError } from '../../services/hr/hr-access';
import { PayslipError } from '../../services/hr/payslip/payslip.service';

const mockHr = {
  downloadPayslip: jest.fn(),
  downloadMonthPayslips: jest.fn(),
  getEmployer: jest.fn(),
  setEmployerNip: jest.fn(),
};

jest.mock('../../services/hr/hr.instance', () => ({ hrService: mockHr }));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    return next();
  },
}));
jest.mock('../../middleware/rate-limiter.middleware', () => ({
  rateLimiter: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

import hrRoutes from '../hr.routes';

const app = express();
app.use(express.json());
app.use('/api/hr', hrRoutes);
const ID = '0b9f2c1e-7777-4777-8777-777777777777';
const PDF = Buffer.from('%PDF-1.3 test');

beforeEach(() => Object.values(mockHr).forEach((m) => m.mockReset()));

describe('HR payslip routes', () => {
  it('single payslip streams a PDF attachment', async () => {
    mockHr.downloadPayslip.mockResolvedValue({ buffer: PDF, fileName: 'pasek-2026-11-0b9f2c1e.pdf' });
    const res = await request(app).get(`/api/hr/payroll/${ID}/payslip.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="pasek-2026-11-0b9f2c1e.pdf"');
    expect(mockHr.downloadPayslip).toHaveBeenCalledWith('u1', ID);
  });

  it('invalid id is 400', async () => {
    expect((await request(app).get('/api/hr/payroll/not-a-uuid/payslip.pdf')).status).toBe(400);
    expect(mockHr.downloadPayslip).not.toHaveBeenCalled();
  });

  it('not found is 404', async () => {
    mockHr.downloadPayslip.mockRejectedValue(new PayslipError('hr_payslip_not_found'));
    const res = await request(app).get(`/api/hr/payroll/${ID}/payslip.pdf`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'hr_payslip_not_found' });
  });

  it('month needs a valid period', async () => {
    expect((await request(app).get('/api/hr/payroll/payslips.pdf?period=2026-13')).status).toBe(400);
    expect((await request(app).get('/api/hr/payroll/payslips.pdf')).status).toBe(400);
    mockHr.downloadMonthPayslips.mockResolvedValueOnce({ buffer: PDF, fileName: 'paski-2026-11.pdf' });
    const ok = await request(app).get('/api/hr/payroll/payslips.pdf?period=2026-11');
    expect(ok.status).toBe(200);
    expect(ok.headers['content-disposition']).toBe('attachment; filename="paski-2026-11.pdf"');
    mockHr.downloadMonthPayslips.mockRejectedValueOnce(new HrAdminOnlyError());
    const forbidden = await request(app).get('/api/hr/payroll/payslips.pdf?period=2026-11');
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ error: 'hr_admin_only' });
    mockHr.downloadMonthPayslips.mockRejectedValueOnce(new PayslipError('hr_payslips_empty'));
    expect((await request(app).get('/api/hr/payroll/payslips.pdf?period=2026-11')).status).toBe(404);
  });

  it('month route is not captured by the :id route', async () => {
    mockHr.downloadMonthPayslips.mockResolvedValue({ buffer: PDF, fileName: 'paski-2026-11.pdf' });
    await request(app).get('/api/hr/payroll/payslips.pdf?period=2026-11');
    expect(mockHr.downloadMonthPayslips).toHaveBeenCalledWith('u1', '2026-11');
    expect(mockHr.downloadPayslip).not.toHaveBeenCalled();
  });

  it('employer get and put', async () => {
    const info = { name: 'Firma Testowa', nip: '5260250274', editable: true };
    mockHr.getEmployer.mockResolvedValue(info);
    const got = await request(app).get('/api/hr/employer');
    expect(got.status).toBe(200);
    expect(got.body).toEqual({ success: true, data: info });

    mockHr.setEmployerNip.mockResolvedValueOnce(info);
    const put = await request(app).put('/api/hr/employer').send({ nip: '5260250274' });
    expect(put.status).toBe(200);
    expect(mockHr.setEmployerNip).toHaveBeenCalledWith('u1', '5260250274');

    mockHr.setEmployerNip.mockRejectedValueOnce(new PayslipError('hr_invalid_nip'));
    expect((await request(app).put('/api/hr/employer').send({ nip: '5260250275' })).body).toEqual({ error: 'hr_invalid_nip' });
    mockHr.setEmployerNip.mockRejectedValueOnce(new PayslipError('hr_employer_personal'));
    expect((await request(app).put('/api/hr/employer').send({ nip: null })).status).toBe(400);
    expect((await request(app).put('/api/hr/employer').send({ nip: 5 })).status).toBe(400);
  });
});
