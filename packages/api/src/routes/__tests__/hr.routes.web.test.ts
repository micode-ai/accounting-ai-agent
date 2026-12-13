import express from 'express';
import request from 'supertest';

const mockHr = {
  getAccessInfo: jest.fn(),
  getVacationBalance: jest.fn(),
  updateEmployee: jest.fn(),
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

beforeEach(() => Object.values(mockHr).forEach((m) => m.mockReset()));

describe('GET /api/hr/access', () => {
  it('returns the caller role and linked card', async () => {
    mockHr.getAccessInfo.mockResolvedValue({ role: 'admin', linkedEmployeeId: 'e1' });
    const res = await request(app).get('/api/hr/access');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ role: 'admin', linkedEmployeeId: 'e1' });
    expect(mockHr.getAccessInfo).toHaveBeenCalledWith('u1');
  });
});

describe('GET /api/hr/vacation-balance', () => {
  it('requires employeeId and year (400)', async () => {
    expect((await request(app).get('/api/hr/vacation-balance?year=2026')).status).toBe(400);
    expect((await request(app).get('/api/hr/vacation-balance?employeeId=00000000-0000-0000-0000-000000000001')).status).toBe(400);
  });

  it('maps a not-visible employee to 404', async () => {
    mockHr.getVacationBalance.mockResolvedValue(null);
    const res = await request(app).get('/api/hr/vacation-balance?employeeId=00000000-0000-0000-0000-000000000001&year=2026');
    expect(res.status).toBe(404);
  });

  it('returns the balance from the stored entitlement', async () => {
    const b = { employeeId: 'e1', year: 2026, totalEntitlement: 20, usedDays: 7, remaining: 13 };
    mockHr.getVacationBalance.mockResolvedValue(b);
    const res = await request(app).get('/api/hr/vacation-balance?employeeId=00000000-0000-0000-0000-000000000001&year=2026');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(b);
    expect(mockHr.getVacationBalance).toHaveBeenCalledWith('u1', '00000000-0000-0000-0000-000000000001', 2026, undefined);
  });
});

describe('PUT /api/hr/employees/:id vacation entitlement', () => {
  it('rejects 25 days (400)', async () => {
    const res = await request(app).put('/api/hr/employees/e1').send({ vacationEntitlementDays: 25 });
    expect(res.status).toBe(400);
    expect(mockHr.updateEmployee).not.toHaveBeenCalled();
  });
});

describe('GET /api/hr/payroll limit and year', () => {
  beforeEach(() => { (mockHr as any).getPayrollRecords = jest.fn().mockResolvedValue({ data: [], total: 0 }); });

  it('passes limit up to 500 and a year as a period range', async () => {
    const res = await request(app).get('/api/hr/payroll?limit=500&year=2026');
    expect(res.status).toBe(200);
    expect((mockHr as any).getPayrollRecords).toHaveBeenCalledWith('u1', expect.objectContaining({
      limit: 500, periodFrom: '2026-01', periodTo: '2026-12',
    }));
  });

  it('rejects limit 501', async () => {
    expect((await request(app).get('/api/hr/payroll?limit=501')).status).toBe(400);
  });
});

describe('calculate month routes', () => {
  beforeEach(() => {
    (mockHr as any).previewPayrollMonth = jest.fn().mockResolvedValue({ rows: [], skipped: [] });
    (mockHr as any).savePayrollBatch = jest.fn().mockResolvedValue({ saved: 1 });
  });

  it('POST /payroll/calculate-month validates the period', async () => {
    expect((await request(app).post('/api/hr/payroll/calculate-month').send({ period: '2026-13x' })).status).toBe(400);
    const res = await request(app).post('/api/hr/payroll/calculate-month').send({ period: '2026-12' });
    expect(res.status).toBe(200);
    expect((mockHr as any).previewPayrollMonth).toHaveBeenCalledWith('u1', '2026-12');
  });

  it('POST /payroll/batch rejects an empty rows array (400)', async () => {
    expect((await request(app).post('/api/hr/payroll/batch').send({ period: '2026-12', rows: [] })).status).toBe(400);
  });

  it('POST /payroll/batch maps already_saved to 409', async () => {
    const { PayrollMonthError } = jest.requireActual('../../services/hr/payroll-month.service');
    (mockHr as any).savePayrollBatch.mockRejectedValue(new PayrollMonthError('already_saved'));
    const res = await request(app).post('/api/hr/payroll/batch')
      .send({ period: '2026-12', rows: [{ contractId: '00000000-0000-0000-0000-000000000001' }] });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'already_saved' });
  });
});

describe('employees list with former and link by email', () => {
  beforeEach(() => {
    (mockHr as any).getEmployees = jest.fn().mockResolvedValue({ data: [], total: 0 });
    (mockHr as any).findOrgMemberByEmail = jest.fn();
  });

  it('GET /employees?includeDeleted=true asks for former employees too', async () => {
    await request(app).get('/api/hr/employees?includeDeleted=true&limit=100');
    expect((mockHr as any).getEmployees).toHaveBeenCalledWith('u1', expect.objectContaining({ includeDeleted: true, limit: 100 }));
  });

  it('PUT /employees/:id resolves linkedUserEmail to the member id', async () => {
    (mockHr as any).findOrgMemberByEmail.mockResolvedValue({ userId: '00000000-0000-0000-0000-0000000000aa', email: 'jan@firma.pl' });
    mockHr.updateEmployee.mockResolvedValue({ id: 'e1' });
    const res = await request(app).put('/api/hr/employees/e1').send({ linkedUserEmail: 'jan@firma.pl' });
    expect(res.status).toBe(200);
    expect(mockHr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({ linkedUserId: '00000000-0000-0000-0000-0000000000aa' }));
  });

  it('PUT /employees/:id with an unknown member email is 400 hr_link_invalid', async () => {
    (mockHr as any).findOrgMemberByEmail.mockResolvedValue(null);
    const res = await request(app).put('/api/hr/employees/e1').send({ linkedUserEmail: 'nobody@x.pl' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'hr_link_invalid' });
    expect(mockHr.updateEmployee).not.toHaveBeenCalled();
  });

  it('PUT /employees/:id with an empty linkedUserEmail unlinks', async () => {
    mockHr.updateEmployee.mockResolvedValue({ id: 'e1' });
    await request(app).put('/api/hr/employees/e1').send({ linkedUserEmail: '' });
    expect(mockHr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({ linkedUserId: null }));
  });
});

describe('list limits for the web', () => {
  beforeEach(() => {
    (mockHr as any).getContracts = jest.fn().mockResolvedValue({ data: [], total: 0 });
    (mockHr as any).getAbsences = jest.fn().mockResolvedValue({ data: [], total: 0 });
  });

  it('GET /contracts passes limit (capped at 100)', async () => {
    await request(app).get('/api/hr/contracts?limit=100');
    expect((mockHr as any).getContracts).toHaveBeenCalledWith('u1', expect.objectContaining({ limit: 100 }));
    await request(app).get('/api/hr/contracts?limit=5000');
    expect((mockHr as any).getContracts).toHaveBeenLastCalledWith('u1', expect.objectContaining({ limit: 100 }));
  });

  it('GET /absences passes limit', async () => {
    await request(app).get('/api/hr/absences?limit=100&year=2026');
    expect((mockHr as any).getAbsences).toHaveBeenCalledWith('u1', expect.objectContaining({ limit: 100, year: 2026 }));
  });
});

describe('payroll scope for the web', () => {
  it('GET /payroll?scope=hr passes the /hr scope', async () => {
    (mockHr as any).getPayrollRecords = jest.fn().mockResolvedValue({ data: [], total: 0 });
    await request(app).get('/api/hr/payroll?period=2026-12&scope=hr&limit=500');
    expect((mockHr as any).getPayrollRecords).toHaveBeenCalledWith('u1', expect.objectContaining({ scope: 'hr', limit: 500 }));
  });
});
