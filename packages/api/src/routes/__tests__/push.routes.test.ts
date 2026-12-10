import express from 'express';
import request from 'supertest';

const mockSvc = {
  isEnabled: jest.fn(),
  getPublicKey: jest.fn(),
  subscribe: jest.fn(),
  unsubscribe: jest.fn(),
  sendToUser: jest.fn(),
};
const mockUserFind = jest.fn();
const mockUserUpdate = jest.fn();
const mockSubCount = jest.fn();

jest.mock('../../services/notifications/push-notification.instance', () => ({ pushNotificationService: mockSvc }));
jest.mock('../../lib/prisma', () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFind(...a), update: (...a: unknown[]) => mockUserUpdate(...a) },
    pushSubscription: { count: (...a: unknown[]) => mockSubCount(...a) },
  },
}));
jest.mock('../../middleware/rate-limiter.middleware', () => ({ rateLimiter: () => (_q: unknown, _s: unknown, n: () => void) => n() }));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    next();
  },
}));

import pushRoutes from '../push.routes';

const app = express();
app.use(express.json());
app.use('/api/push', pushRoutes);

const validSub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } };

beforeEach(() => {
  Object.values(mockSvc).forEach((m) => m.mockReset());
  mockUserFind.mockReset();
  mockUserUpdate.mockReset();
  mockSubCount.mockReset();
});

describe('GET /vapid-public-key', () => {
  test('503 push_disabled when no key', async () => {
    mockSvc.getPublicKey.mockReturnValue(null);
    const res = await request(app).get('/api/push/vapid-public-key');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ success: false, error: 'push_disabled' });
  });
  test('returns the public key', async () => {
    mockSvc.getPublicKey.mockReturnValue('PUB');
    const res = await request(app).get('/api/push/vapid-public-key');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { publicKey: 'PUB' } });
  });
});

describe('POST /subscriptions', () => {
  test('201 and passes user id, falling back to user-agent header', async () => {
    const res = await request(app).post('/api/push/subscriptions').set('User-Agent', 'UA/1').send(validSub);
    expect(res.status).toBe(201);
    expect(mockSvc.subscribe).toHaveBeenCalledWith('u1', { ...validSub, userAgent: 'UA/1' });
  });
  test('body userAgent wins over header', async () => {
    await request(app).post('/api/push/subscriptions').set('User-Agent', 'UA/1').send({ ...validSub, userAgent: 'Body' });
    expect(mockSvc.subscribe).toHaveBeenCalledWith('u1', { ...validSub, userAgent: 'Body' });
  });
  test('a body userAgent over 512 chars is truncated, not rejected', async () => {
    const res = await request(app).post('/api/push/subscriptions').send({ ...validSub, userAgent: 'B'.repeat(2000) });
    expect(res.status).toBe(201);
    expect(mockSvc.subscribe).toHaveBeenCalledWith('u1', { ...validSub, userAgent: 'B'.repeat(512) });
  });
  test('an over-long User-Agent header fallback is truncated too', async () => {
    const res = await request(app).post('/api/push/subscriptions').set('User-Agent', 'H'.repeat(1000)).send(validSub);
    expect(res.status).toBe(201);
    expect(mockSvc.subscribe).toHaveBeenCalledWith('u1', { ...validSub, userAgent: 'H'.repeat(512) });
  });
  test('400 on non-https endpoint', async () => {
    const res = await request(app).post('/api/push/subscriptions').send({ ...validSub, endpoint: 'http://x.com/a' });
    expect(res.status).toBe(400);
    expect(mockSvc.subscribe).not.toHaveBeenCalled();
  });
  test.each([
    'https://push.example.com/abc',
    'https://fcm.googleapis.com.evil.com/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/x',
  ])('400 validation_error for a non-push-service endpoint %s', async (endpoint) => {
    const res = await request(app).post('/api/push/subscriptions').send({ ...validSub, endpoint });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_error');
    expect(mockSvc.subscribe).not.toHaveBeenCalled();
  });
  test('400 on missing keys', async () => {
    const res = await request(app).post('/api/push/subscriptions').send({ endpoint: validSub.endpoint, keys: { p256dh: 'p' } });
    expect(res.status).toBe(400);
  });
  test('400 on endpoint over 2048 chars', async () => {
    const res = await request(app).post('/api/push/subscriptions').send({ ...validSub, endpoint: 'https://x.com/' + 'a'.repeat(2048) });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /subscriptions', () => {
  test('204 and unsubscribes', async () => {
    const res = await request(app).delete('/api/push/subscriptions').send({ endpoint: validSub.endpoint });
    expect(res.status).toBe(204);
    expect(mockSvc.unsubscribe).toHaveBeenCalledWith('u1', validSub.endpoint);
  });
  test('400 without endpoint', async () => {
    expect((await request(app).delete('/api/push/subscriptions').send({})).status).toBe(400);
  });
});

describe('POST /test', () => {
  test.each([['pl', 'Powiadomienia'], ['en', 'Notifications'], ['ru', 'Уведомления']])('localized for %s', async (locale, frag) => {
    mockSvc.isEnabled.mockReturnValue(true);
    mockUserFind.mockResolvedValue({ locale });
    mockSvc.sendToUser.mockResolvedValue({ sent: 1, removed: 0 });
    const res = await request(app).post('/api/push/test');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { sent: 1 } });
    const payload = mockSvc.sendToUser.mock.calls[0][1];
    expect(`${payload.title} ${payload.body}`).toContain(frag);
  });
  test('defaults to pl for unknown locale', async () => {
    mockSvc.isEnabled.mockReturnValue(true);
    mockUserFind.mockResolvedValue({ locale: 'de' });
    mockSvc.sendToUser.mockResolvedValue({ sent: 0, removed: 0 });
    await request(app).post('/api/push/test');
    expect(mockSvc.sendToUser.mock.calls[0][1].title).toContain('Powiadomienia');
  });
  test('503 when disabled', async () => {
    mockSvc.isEnabled.mockReturnValue(false);
    const res = await request(app).post('/api/push/test');
    expect(res.status).toBe(503);
    expect(mockSvc.sendToUser).not.toHaveBeenCalled();
  });
});

describe('preferences', () => {
  test('GET returns enabled, leadDays and device count', async () => {
    mockUserFind.mockResolvedValue({ pushRemindersEnabled: true, pushReminderLeadDays: 3 });
    mockSubCount.mockResolvedValue(2);
    const res = await request(app).get('/api/push/preferences');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { enabled: true, leadDays: 3, devices: 2 } });
    expect(mockSubCount).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });
  test('PATCH rejects leadDays 5', async () => {
    const res = await request(app).patch('/api/push/preferences').send({ leadDays: 5 });
    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
  test('PATCH updates and returns preferences', async () => {
    mockUserUpdate.mockResolvedValue({ pushRemindersEnabled: false, pushReminderLeadDays: 7 });
    mockSubCount.mockResolvedValue(1);
    const res = await request(app).patch('/api/push/preferences').send({ enabled: false, leadDays: 7 });
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'u1' },
      data: { pushRemindersEnabled: false, pushReminderLeadDays: 7 },
    }));
    expect(res.body.data).toEqual({ enabled: false, leadDays: 7, devices: 1 });
  });
});
