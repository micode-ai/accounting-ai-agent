import express from 'express';
import request from 'supertest';

const mockHr = { markPayrollPaid: jest.fn() };

jest.mock('../../services/hr/hr.instance', () => ({ hrService: mockHr }));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.headers.authorization !== 'Bearer ok') return res.status(401).json({ error: 'Unauthorized' });
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    return next();
  },
}));

import hrRoutes from '../hr.routes';

const app = express();
app.use(express.json());
app.use('/api/hr', hrRoutes);
const auth = { Authorization: 'Bearer ok' };

beforeEach(() => mockHr.markPayrollPaid.mockReset());

describe('PATCH /api/hr/payroll/:id/paid', () => {
  it('401 without token', async () => {
    expect((await request(app).patch('/api/hr/payroll/pr1/paid').send({ paid: true })).status).toBe(401);
    expect(mockHr.markPayrollPaid).not.toHaveBeenCalled();
  });

  it('marks paid with the given date', async () => {
    mockHr.markPayrollPaid.mockResolvedValue({ id: 'pr1', paidAt: '2026-12-10T00:00:00.000Z' });
    const res = await request(app).patch('/api/hr/payroll/pr1/paid').set(auth).send({ paid: true, paidAt: '2026-12-10' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 'pr1', paidAt: '2026-12-10T00:00:00.000Z' });
    expect(mockHr.markPayrollPaid).toHaveBeenCalledWith('u1', 'pr1', true, new Date('2026-12-10'));
  });

  it('unmarks with paid=false', async () => {
    mockHr.markPayrollPaid.mockResolvedValue({ id: 'pr1', paidAt: null });
    await request(app).patch('/api/hr/payroll/pr1/paid').set(auth).send({ paid: false });
    expect(mockHr.markPayrollPaid).toHaveBeenCalledWith('u1', 'pr1', false, undefined);
  });

  it('paidAt null means today, not 1970', async () => {
    mockHr.markPayrollPaid.mockResolvedValue({ id: 'pr1' });
    await request(app).patch('/api/hr/payroll/pr1/paid').set(auth).send({ paid: true, paidAt: null });
    expect(mockHr.markPayrollPaid).toHaveBeenCalledWith('u1', 'pr1', true, undefined);
  });

  it('400 on an invalid body', async () => {
    const res = await request(app).patch('/api/hr/payroll/pr1/paid').set(auth).send({ paid: 'yes' });
    expect(res.status).toBe(400);
    expect(mockHr.markPayrollPaid).not.toHaveBeenCalled();
  });

  it('404 when the record is not the user\'s', async () => {
    mockHr.markPayrollPaid.mockResolvedValue(null);
    expect((await request(app).patch('/api/hr/payroll/px/paid').set(auth).send({ paid: true })).status).toBe(404);
  });
});
