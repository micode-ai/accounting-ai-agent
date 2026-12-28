import express from 'express';
import request from 'supertest';

const mockSvc = {
  isEnabled: jest.fn(),
  createIntent: jest.fn(),
  createCheckout: jest.fn(),
};

jest.mock('../../services/play-billing/play-alt-billing.instance', () => ({ playAltBillingService: mockSvc }));
jest.mock('../../middleware/rate-limiter.middleware', () => ({ rateLimiter: () => (_q: unknown, _s: unknown, n: () => void) => n() }));
const mockAuthenticate = jest.fn((req: express.Request, _res: express.Response, next: express.NextFunction) => {
  req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
  next();
});
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => mockAuthenticate(req, res, next),
}));

import playBillingRoutes from '../play-billing.routes';
import { PlayAltBillingError } from '../../services/play-billing/play-alt-billing.errors';

const app = express();
app.use(express.json());
app.use('/api/billing/play-alt', playBillingRoutes);

const NONCE = 'ab'.repeat(32);

beforeEach(() => {
  Object.values(mockSvc).forEach((m) => m.mockReset());
  mockAuthenticate.mockClear();
});

describe('GET /status', () => {
  it.each([true, false])('returns enabled=%s without authentication', async (enabled) => {
    mockSvc.isEnabled.mockReturnValue(enabled);
    const res = await request(app).get('/api/billing/play-alt/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { enabled } });
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });
});

describe('POST /intent', () => {
  it('requires authentication and returns the nonce', async () => {
    mockSvc.createIntent.mockResolvedValue({ nonce: NONCE, expiresAt: '2026-12-15T12:10:00.000Z' });
    const res = await request(app).post('/api/billing/play-alt/intent').send({ priceId: 'price_monthly' });
    expect(mockAuthenticate).toHaveBeenCalled();
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ nonce: NONCE, expiresAt: '2026-12-15T12:10:00.000Z' });
    expect(mockSvc.createIntent).toHaveBeenCalledWith('u1', 'price_monthly');
  });

  it('400 without priceId', async () => {
    const res = await request(app).post('/api/billing/play-alt/intent').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_error');
  });

  it.each([
    ['already_subscribed', 409],
    ['disabled', 404],
    ['invalid_price', 400],
  ] as const)('maps %s to %i', async (code, status) => {
    mockSvc.createIntent.mockRejectedValue(new PlayAltBillingError(code));
    const res = await request(app).post('/api/billing/play-alt/intent').send({ priceId: 'p' });
    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ success: false, error: code });
  });
});

describe('POST /checkout', () => {
  it('needs no JWT and returns the checkout URL', async () => {
    mockSvc.createCheckout.mockResolvedValue({ checkoutUrl: 'https://checkout.stripe.com/c/x' });
    const res = await request(app).post('/api/billing/play-alt/checkout').send({ nonce: NONCE, externalTransactionToken: 'tok' });
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ checkoutUrl: 'https://checkout.stripe.com/c/x' });
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockSvc.createCheckout).toHaveBeenCalledWith(NONCE, 'tok');
  });

  it('410 nonce_invalid for a used or expired nonce', async () => {
    mockSvc.createCheckout.mockRejectedValue(new PlayAltBillingError('nonce_invalid'));
    const res = await request(app).post('/api/billing/play-alt/checkout').send({ nonce: NONCE, externalTransactionToken: 'tok' });
    expect(res.status).toBe(410);
    expect(res.body.error).toBe('nonce_invalid');
  });

  it('400 for a malformed nonce or token, without echoing them', async () => {
    const res = await request(app)
      .post('/api/billing/play-alt/checkout')
      .send({ nonce: 'secret-nonce', externalTransactionToken: 'x'.repeat(2049) });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('secret-nonce');
    expect(mockSvc.createCheckout).not.toHaveBeenCalled();
  });

  it('500 internal_error for unexpected failures', async () => {
    mockSvc.createCheckout.mockRejectedValue(new Error('db down'));
    const res = await request(app).post('/api/billing/play-alt/checkout').send({ nonce: NONCE, externalTransactionToken: 'tok' });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, error: 'internal_error' });
  });
});
