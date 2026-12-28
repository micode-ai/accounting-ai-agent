import express from 'express';
import request from 'supertest';
import { HrAdminOnlyError } from '../../services/hr/hr-access';

const mockHr = {
  listHrChecks: jest.fn(),
  dismissHrCheck: jest.fn(),
  undismissHrCheck: jest.fn(),
  muteHrReconciliation: jest.fn(),
  unmuteHrReconciliation: jest.fn(),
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
const ID = '6f1c2b1e-1111-4111-8111-111111111111';

beforeEach(() => Object.values(mockHr).forEach((m) => m.mockReset()));

describe('HR checks routes', () => {
  it('GET /api/hr/checks returns the list', async () => {
    const data = { items: [], counts: { urgent: 0, normal: 0 }, muted: [] };
    mockHr.listHrChecks.mockResolvedValue(data);
    const res = await request(app).get('/api/hr/checks');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data });
    expect(mockHr.listHrChecks).toHaveBeenCalledWith('u1');
  });

  it('dismiss and undismiss pass the decoded key', async () => {
    const key = `unpaid:${ID}`;
    expect((await request(app).post(`/api/hr/checks/${encodeURIComponent(key)}/dismiss`)).status).toBe(200);
    expect(mockHr.dismissHrCheck).toHaveBeenCalledWith('u1', key);
    expect((await request(app).delete(`/api/hr/checks/${encodeURIComponent(key)}/dismiss`)).status).toBe(200);
    expect(mockHr.undismissHrCheck).toHaveBeenCalledWith('u1', key);
  });

  it('mute and unmute', async () => {
    expect((await request(app).post(`/api/hr/checks/mute/${ID}`)).status).toBe(200);
    expect(mockHr.muteHrReconciliation).toHaveBeenCalledWith('u1', ID);
    expect((await request(app).delete(`/api/hr/checks/mute/${ID}`)).status).toBe(200);
    expect(mockHr.unmuteHrReconciliation).toHaveBeenCalledWith('u1', ID);
  });

  it('a member gets 403 hr_admin_only', async () => {
    mockHr.listHrChecks.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).get('/api/hr/checks');
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'hr_admin_only' });
  });

  it('a bad employee id in mute gives 400', async () => {
    expect((await request(app).post('/api/hr/checks/mute/not-a-uuid')).status).toBe(400);
    expect(mockHr.muteHrReconciliation).not.toHaveBeenCalled();
  });

  it('service errors map to 400 and 404', async () => {
    const { HrChecksError } = await import('../../services/hr/checks/hr-checks.service');
    mockHr.dismissHrCheck.mockRejectedValue(new HrChecksError('hr_check_invalid_key'));
    expect((await request(app).post('/api/hr/checks/bad/dismiss')).status).toBe(400);
    mockHr.muteHrReconciliation.mockRejectedValue(new HrChecksError('hr_employee_not_found'));
    expect((await request(app).post(`/api/hr/checks/mute/${ID}`)).status).toBe(404);
  });
});
