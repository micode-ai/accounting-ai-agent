import express from 'express';
import request from 'supertest';

const mockCreate = jest.fn();
jest.mock('../../services/audit-log.instance', () => ({ auditLogService: { create: (...a: unknown[]) => mockCreate(...a) } }));
jest.mock('../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { auditLogMiddleware } from '../audit-log.middleware';

// Mounted exactly like src/index.ts: app.use('/api', auditLogMiddleware).
const app = express();
app.use(express.json());
app.use('/api', auditLogMiddleware);
app.all('*', (_req, res) => res.status(200).json({ ok: true }));

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue(undefined);
});

describe('auditLogMiddleware', () => {
  test('audits a regular mutating request', async () => {
    await request(app).post('/api/contractors').send({ name: 'ACME' });
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ entity: 'contractors', changes: { name: 'ACME' } }));
  });

  test.each([
    ['POST', '/api/push/subscriptions'],
    ['DELETE', '/api/push/subscriptions'],
  ])('never stores push subscription secrets (%s %s)', async (method, path) => {
    const body = { endpoint: 'https://fcm.googleapis.com/fcm/send/secret', keys: { p256dh: 'p', auth: 'a' } };
    await (method === 'POST' ? request(app).post(path) : request(app).delete(path)).send(body);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('skip prefixes match the full path under the /api mount (login body is not stored)', async () => {
    await request(app).post('/api/auth/login').send({ email: 'a@b.c', password: 'secret' });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test.each(['/API/AUTH/LOGIN', '/api/Push/Subscriptions'])('skip prefixes are case-insensitive (%s)', async (path) => {
    await request(app).post(path).send({ email: 'a@b.c', password: 'secret' });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('account deletion body (typed email + password) is never stored', async () => {
    await request(app).delete('/api/users/me').send({ confirmEmail: 'a@b.c', password: 'secret' });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('push preferences are still audited', async () => {
    await request(app).patch('/api/push/preferences').send({ enabled: false });
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ entity: 'push' }));
  });
});
