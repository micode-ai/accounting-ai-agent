import express from 'express';
import request from 'supertest';
import { HrAdminOnlyError, HrLinkError } from '../../services/hr/hr-access';

const mockHr = {
  createEmployee: jest.fn(),
  updateEmployee: jest.fn(),
  getLinkSuggestion: jest.fn(),
  markPayrollPaid: jest.fn(),
  createAbsence: jest.fn(),
};

jest.mock('../../services/hr/hr.instance', () => ({ hrService: mockHr }));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    return next();
  },
}));

import hrRoutes from '../hr.routes';

const app = express();
app.use(express.json());
app.use('/api/hr', hrRoutes);

beforeEach(() => Object.values(mockHr).forEach((m) => m.mockReset()));

describe('HR routes map access errors', () => {
  it('member creating an employee gets 403 hr_admin_only', async () => {
    mockHr.createEmployee.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).post('/api/hr/employees').send({ firstName: 'A', lastName: 'B' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'hr_admin_only' });
  });

  it('member marking payroll paid gets 403', async () => {
    mockHr.markPayrollPaid.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).patch('/api/hr/payroll/p1/paid').send({ paid: true });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'hr_admin_only' });
  });

  it('member adding an absence gets 403', async () => {
    mockHr.createAbsence.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).post('/api/hr/absences').send({
      employeeId: '6f1c2b1e-1111-4111-8111-111111111111',
      type: 'vacation',
      startDate: '2026-05-04',
      endDate: '2026-05-05',
      businessDays: 2,
    });
    expect(res.status).toBe(403);
  });
});

describe('employee linking', () => {
  const memberId = '6f1c2b1e-2222-4222-8222-222222222222';

  it('PUT with linkedUserId passes it to the service', async () => {
    mockHr.updateEmployee.mockResolvedValue({ id: 'e1', linkedUserId: memberId });
    const res = await request(app).put('/api/hr/employees/e1').send({ linkedUserId: memberId });
    expect(res.status).toBe(200);
    expect(mockHr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', { linkedUserId: memberId });
  });

  it('PUT with linkedUserId null unlinks', async () => {
    mockHr.updateEmployee.mockResolvedValue({ id: 'e1', linkedUserId: null });
    await request(app).put('/api/hr/employees/e1').send({ linkedUserId: null });
    expect(mockHr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', { linkedUserId: null });
  });

  it('a taken link answers 409 hr_link_taken', async () => {
    mockHr.updateEmployee.mockRejectedValue(new HrLinkError('hr_link_taken'));
    const res = await request(app).put('/api/hr/employees/e1').send({ linkedUserId: memberId });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'hr_link_taken' });
  });

  it('an invalid link answers 400 hr_link_invalid', async () => {
    mockHr.updateEmployee.mockRejectedValue(new HrLinkError('hr_link_invalid'));
    const res = await request(app).put('/api/hr/employees/e1').send({ linkedUserId: memberId });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'hr_link_invalid' });
  });

  it('GET link-suggestion returns the suggestion', async () => {
    mockHr.getLinkSuggestion.mockResolvedValue({ userId: memberId, email: 'jan@x.pl', name: 'Jan' });
    const res = await request(app).get('/api/hr/employees/e1/link-suggestion');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ suggestion: { userId: memberId, email: 'jan@x.pl', name: 'Jan' } });
    expect(mockHr.getLinkSuggestion).toHaveBeenCalledWith('u1', 'e1');
  });

  it('GET link-suggestion answers null when nothing matches', async () => {
    mockHr.getLinkSuggestion.mockResolvedValue(null);
    const res = await request(app).get('/api/hr/employees/e1/link-suggestion');
    expect(res.body).toEqual({ suggestion: null });
  });

  it('GET link-suggestion is 403 for members', async () => {
    mockHr.getLinkSuggestion.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).get('/api/hr/employees/e1/link-suggestion');
    expect(res.status).toBe(403);
  });
});
