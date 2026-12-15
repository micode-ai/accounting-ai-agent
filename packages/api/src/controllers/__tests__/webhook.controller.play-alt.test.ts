/**
 * Stripe webhook: Play alternative billing runs after the subscription handling; a recording failure
 * returns 500 so Stripe retries (otherwise the transaction would never be reported to Google).
 */

const mockHandleSubscription = jest.fn();
const mockHandlePlay = jest.fn();
const mockConstructEvent = jest.fn();

jest.mock('../../config/stripe.config', () => ({
  isStripeConfigured: () => true,
  getStripeClient: () => ({ webhooks: { constructEvent: mockConstructEvent } }),
  STRIPE_CONFIG: { webhookSecret: 'whsec_test' },
}));
jest.mock('../../services/subscription.instance', () => ({
  subscriptionService: { handleWebhookEvent: (...a: unknown[]) => mockHandleSubscription(...a) },
}));
jest.mock('../../services/play-billing/play-alt-billing.instance', () => ({
  playAltBillingService: { handleStripeEvent: (...a: unknown[]) => mockHandlePlay(...a) },
}));

import { webhookController } from '../webhook.controller';

const event = { id: 'evt_1', type: 'invoice.paid', data: { object: {} } };

function call() {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  const req = { headers: { 'stripe-signature': 'sig' }, body: Buffer.from('{}') };
  return webhookController.handleStripeWebhook(req as any, res as any).then(() => res);
}

beforeEach(() => {
  mockConstructEvent.mockReturnValue(event);
  mockHandleSubscription.mockReset().mockResolvedValue(undefined);
  mockHandlePlay.mockReset().mockResolvedValue(undefined);
});

it('passes the event to both handlers and answers 200', async () => {
  const res = await call();
  expect(mockHandleSubscription).toHaveBeenCalledWith(event);
  expect(mockHandlePlay).toHaveBeenCalledWith(event);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith({ received: true });
});

it('still records the Play transaction when the subscription handling fails (200, no retry)', async () => {
  mockHandleSubscription.mockRejectedValue(new Error('boom'));
  const res = await call();
  expect(mockHandlePlay).toHaveBeenCalledWith(event);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith({ received: true, error: 'Processing failed' });
});

it('answers 500 so Stripe retries when the Play transaction could not be recorded', async () => {
  mockHandlePlay.mockRejectedValue(new Error('db down'));
  const res = await call();
  expect(res.status).toHaveBeenCalledWith(500);
});
