import express from 'express';
import request from 'supertest';

const mockSvc = {
  list: jest.fn(),
  setStatus: jest.fn(),
  confirmSuggestion: jest.fn(),
  rejectSuggestion: jest.fn(),
  setOptOut: jest.fn(),
  dismissHint: jest.fn(),
  createCustom: jest.fn(),
  updateCustom: jest.fn(),
  deleteCustom: jest.fn(),
};

jest.mock('../../services/reminders/reminders.instance', () => ({ remindersService: mockSvc }));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.headers.authorization !== 'Bearer ok') return res.status(401).json({ success: false });
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    return next();
  },
}));

import remindersRoutes from '../reminders.routes';
import { ReminderNotFoundError, ReminderValidationError } from '../../services/reminders/reminders.types';
import { logger } from '../../utils/logger';

const app = express();
app.use(express.json());
app.use('/api/reminders', remindersRoutes);

const auth = { Authorization: 'Bearer ok' };
const UUID = '123e4567-e89b-42d3-a456-426614174000';

beforeEach(() => {
  Object.values(mockSvc).forEach((m) => m.mockReset());
});

describe('auth', () => {
  test('401 without token', async () => {
    expect((await request(app).get('/api/reminders')).status).toBe(401);
    expect(mockSvc.list).not.toHaveBeenCalled();
  });
});

describe('GET /', () => {
  test('defaults locale pl and returns data', async () => {
    mockSvc.list.mockResolvedValue({ items: [], hidden: [], hints: [] });
    const res = await request(app).get('/api/reminders').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { items: [], hidden: [], hints: [] } });
    expect(mockSvc.list).toHaveBeenCalledWith('u1', { locale: 'pl' });
  });
  test('parses locale and local-midnight from/to', async () => {
    mockSvc.list.mockResolvedValue({ items: [], hidden: [], hints: [] });
    await request(app).get('/api/reminders?locale=ru&from=2026-12-01&to=2026-12-31').set(auth);
    expect(mockSvc.list).toHaveBeenCalledWith('u1', {
      locale: 'ru',
      from: new Date(2026, 11, 1),
      to: new Date(2026, 11, 31),
    });
  });
  test.each([
    ['bad locale', 'locale=de'],
    ['bad date', 'from=2026-1-1'],
    ['impossible date', 'from=2026-02-31'],
    ['to before from', 'from=2026-12-10&to=2026-12-01'],
    ['span over 120 days', 'from=2026-01-01&to=2026-06-01'],
  ])('400 on %s', async (_n, qs) => {
    const res = await request(app).get(`/api/reminders?${qs}`).set(auth);
    expect(res.status).toBe(400);
    expect(mockSvc.list).not.toHaveBeenCalled();
  });
  test('500 generic on unknown error', async () => {
    mockSvc.list.mockRejectedValue(new Error('db secret'));
    const res = await request(app).get('/api/reminders').set(auth);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('db secret');
  });

  test('500 logs the error name and message, never the request body', async () => {
    const spy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    class DbError extends Error { name = 'PrismaClientKnownRequestError'; }
    mockSvc.createCustom.mockRejectedValue(new DbError('connection lost'));
    const res = await request(app).post('/api/reminders/custom').set(auth)
      .send({ title: 'Secret title', note: 'private note', date: '2026-07-01' });
    expect(res.status).toBe(500);
    const meta = JSON.stringify(spy.mock.calls.at(-1));
    expect(meta).toContain('PrismaClientKnownRequestError');
    expect(meta).toContain('connection lost');
    expect(meta).toContain('u1');
    expect(meta).not.toContain('Secret title');
    expect(meta).not.toContain('private note');
    spy.mockRestore();
  });
  test('500 does not log a Prisma validation message (it embeds the query arguments)', async () => {
    const spy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    class ValErr extends Error { name = 'PrismaClientValidationError'; }
    mockSvc.createCustom.mockRejectedValue(new ValErr('Invalid invocation: { data: { title: "Secret title" } }'));
    await request(app).post('/api/reminders/custom').set(auth).send({ title: 'Secret title', date: '2026-07-01' });
    const meta = JSON.stringify(spy.mock.calls.at(-1));
    expect(meta).toContain('PrismaClientValidationError');
    expect(meta).not.toContain('Secret title');
    spy.mockRestore();
  });
});

describe('PUT /items/:key/status', () => {
  const key = 'tax:vat-7:2026-12';
  test('sets status with decoded key', async () => {
    const res = await request(app).put(`/api/reminders/items/${encodeURIComponent(key)}/status`).set(auth).send({ status: 'done' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(mockSvc.setStatus).toHaveBeenCalledWith('u1', key, 'done');
  });
  test('400 bad status', async () => {
    const res = await request(app).put('/api/reminders/items/k/status').set(auth).send({ status: 'paid' });
    expect(res.status).toBe(400);
  });
  test('400 over-long key', async () => {
    const res = await request(app).put(`/api/reminders/items/${'a'.repeat(201)}/status`).set(auth).send({ status: 'open' });
    expect(res.status).toBe(400);
  });
  test('404 from NotFound, 400 from Validation', async () => {
    mockSvc.setStatus.mockRejectedValueOnce(new ReminderNotFoundError());
    expect((await request(app).put('/api/reminders/items/k/status').set(auth).send({ status: 'done' })).status).toBe(404);
    mockSvc.setStatus.mockRejectedValueOnce(new ReminderValidationError('bad key'));
    expect((await request(app).put('/api/reminders/items/k/status').set(auth).send({ status: 'done' })).status).toBe(400);
  });
});

describe('POST /items/:key/suggestion', () => {
  test('confirm and reject', async () => {
    expect((await request(app).post('/api/reminders/items/k/suggestion').set(auth).send({ action: 'confirm' })).body).toEqual({ success: true });
    expect(mockSvc.confirmSuggestion).toHaveBeenCalledWith('u1', 'k');
    await request(app).post('/api/reminders/items/k/suggestion').set(auth).send({ action: 'reject' });
    expect(mockSvc.rejectSuggestion).toHaveBeenCalledWith('u1', 'k');
  });
  test('400 bad action', async () => {
    expect((await request(app).post('/api/reminders/items/k/suggestion').set(auth).send({ action: 'x' })).status).toBe(400);
  });
});

describe('PUT /rules/:ruleGroup/opt-out', () => {
  test('sets opt-out', async () => {
    const res = await request(app).put('/api/reminders/rules/zus/opt-out').set(auth).send({ optedOut: true });
    expect(res.status).toBe(200);
    expect(mockSvc.setOptOut).toHaveBeenCalledWith('u1', 'zus', true);
  });
  test('400 unknown rule group or non-boolean', async () => {
    expect((await request(app).put('/api/reminders/rules/nope/opt-out').set(auth).send({ optedOut: true })).status).toBe(400);
    expect((await request(app).put('/api/reminders/rules/zus/opt-out').set(auth).send({ optedOut: 'yes' })).status).toBe(400);
  });
});

describe('POST /hints/:hintKey/dismiss', () => {
  test('dismisses not-vat-payer', async () => {
    const res = await request(app).post('/api/reminders/hints/not-vat-payer/dismiss').set(auth);
    expect(res.status).toBe(200);
    expect(mockSvc.dismissHint).toHaveBeenCalledWith('u1', 'not-vat-payer');
  });
  test('400 other hint', async () => {
    expect((await request(app).post('/api/reminders/hints/other/dismiss').set(auth)).status).toBe(400);
  });
});

describe('custom reminders', () => {
  test('POST creates, trimming title', async () => {
    mockSvc.createCustom.mockResolvedValue({ id: UUID });
    const res = await request(app).post('/api/reminders/custom').set(auth).send({ title: '  Pay  ', date: '2026-12-20', repeat: 'monthly' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, data: { id: UUID } });
    expect(mockSvc.createCustom).toHaveBeenCalledWith('u1', { title: 'Pay', date: '2026-12-20', repeat: 'monthly' });
  });
  test.each([
    [{ title: '   ', date: '2026-12-20' }],
    [{ title: 'a'.repeat(121), date: '2026-12-20' }],
    [{ title: 'a', date: '20-12-2026' }],
    [{ title: 'a', date: '2026-12-20', note: 'n'.repeat(501) }],
    [{ title: 'a', date: '2026-12-20', repeat: 'weekly' }],
  ])('POST 400 on invalid body %#', async (body) => {
    expect((await request(app).post('/api/reminders/custom').set(auth).send(body)).status).toBe(400);
    expect(mockSvc.createCustom).not.toHaveBeenCalled();
  });
  test('PATCH updates', async () => {
    mockSvc.updateCustom.mockResolvedValue({ id: UUID, title: 'N' });
    const res = await request(app).patch(`/api/reminders/custom/${UUID}`).set(auth).send({ title: 'N' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ id: UUID, title: 'N' });
    expect(mockSvc.updateCustom).toHaveBeenCalledWith('u1', UUID, { title: 'N' });
  });
  test('PATCH 400 on empty body or bad uuid', async () => {
    expect((await request(app).patch(`/api/reminders/custom/${UUID}`).set(auth).send({})).status).toBe(400);
    expect((await request(app).patch('/api/reminders/custom/not-a-uuid').set(auth).send({ title: 'N' })).status).toBe(400);
    expect(mockSvc.updateCustom).not.toHaveBeenCalled();
  });
  test('PATCH 404 when not found', async () => {
    mockSvc.updateCustom.mockRejectedValue(new ReminderNotFoundError());
    expect((await request(app).patch(`/api/reminders/custom/${UUID}`).set(auth).send({ title: 'N' })).status).toBe(404);
  });
  test('DELETE', async () => {
    const res = await request(app).delete(`/api/reminders/custom/${UUID}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(mockSvc.deleteCustom).toHaveBeenCalledWith('u1', UUID);
    expect((await request(app).delete('/api/reminders/custom/zzz').set(auth)).status).toBe(400);
  });
});
