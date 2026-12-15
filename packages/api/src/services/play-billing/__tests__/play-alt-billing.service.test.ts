/**
 * PlayAltBillingService: nonce flow, Stripe checkout metadata, recording of paid invoices / refunds as
 * Google external transactions, and reporting (bodies, idempotency, ordering, alerts).
 */

jest.mock('../../telegram.instance', () => ({ telegramService: {} }));
jest.mock('../../referral.instance', () => ({ referralService: {} }));
jest.mock('../../../config/stripe.config', () => ({
  isStripeConfigured: () => true,
  getStripeClient: () => {
    throw new Error('not used');
  },
  STRIPE_CONFIG: { prices: { proMonthly: 'price_monthly', proYearly: 'price_yearly' } },
}));

import type Stripe from 'stripe';
import { PlayAltBillingService, nonceKey, buildCreateBody, buildRefundBody } from '../play-alt-billing.service';
import { PlayAltBillingError } from '../play-alt-billing.errors';
import { GooglePlayApiError } from '../google-play-publisher.client';

// ---------------------------------------------------------------------------
// In-memory fakes
// ---------------------------------------------------------------------------

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond) return cond.in.includes(value);
      if ('not' in cond) return value !== cond.not;
      if ('lt' in cond) return value < cond.lt;
      throw new Error(`unsupported condition on ${key}`);
    }
    return value === cond;
  });
}

let seq = 0;
function makeDb() {
  const tokens: Row[] = [];
  const txs: Row[] = [];
  const users: Row[] = [
    { id: 'u1', subscriptionPlan: 'free', subscriptionStatus: 'active', stripeSubscriptionId: null, deletedAt: null },
  ];
  const now = () => new Date('2026-12-15T12:00:00Z');

  const applyData = (row: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in (v as Row)) row[k] = (row[k] ?? 0) + (v as Row).increment;
      else row[k] = v;
    }
    row.updatedAt = now();
  };

  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: Row) => users.find((u) => u.id === where.id) ?? null),
    },
    playAltBillingToken: {
      create: jest.fn(async ({ data }: Row) => {
        const row = { id: `tok_${++seq}`, stripeCheckoutSessionId: null, stripeSubscriptionId: null, usedAt: null, createdAt: now(), ...data };
        tokens.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = tokens.find((t) => t.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: Row) => {
        const rows = tokens.filter((t) => matches(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      }),
      findUnique: jest.fn(async ({ where }: Row) => tokens.find((t) => matches(t, where)) ?? null),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    playExternalTransaction: {
      findUnique: jest.fn(async ({ where }: Row) => txs.find((t) => matches(t, where)) ?? null),
      findFirst: jest.fn(async ({ where }: Row) => txs.find((t) => matches(t, where)) ?? null),
      upsert: jest.fn(async ({ where, create }: Row) => {
        const existing = txs.find((t) => matches(t, where));
        if (existing) return existing;
        const row = {
          id: `tx_${++seq}`,
          userId: null,
          tokenId: null,
          initialExternalTransactionId: null,
          refundedExternalTransactionId: null,
          stripeSubscriptionId: null,
          stripeInvoiceId: null,
          stripeRefundId: null,
          fullRefund: null,
          status: 'pending',
          attempts: 0,
          lastError: null,
          reportedAt: null,
          createdAt: new Date(now().getTime() + seq),
          updatedAt: now(),
          ...create,
        };
        txs.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = txs.find((t) => t.id === where.id)!;
        applyData(row, data);
        return row;
      }),
      findMany: jest.fn(async ({ where, take }: Row) => txs.filter((t) => matches(t, where)).slice(0, take)),
    },
  };
  return { prisma, tokens, txs, users, now };
}

function makeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    setEx: jest.fn(async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
      return 'OK' as const;
    }),
    getDel: jest.fn(async (key: string) => {
      const v = store.get(key) ?? null;
      store.delete(key);
      return v;
    }),
    setNxPx: jest.fn(async (key: string) => {
      if (store.has(key)) return false;
      store.set(key, '1');
      return true;
    }),
  };
}

function makeService(opts: { flag?: boolean; google?: boolean; stripe?: Row } = {}) {
  const db = makeDb();
  const redis = makeRedis();
  const google = {
    createExternalTransaction: jest.fn().mockResolvedValue({ alreadyExisted: false }),
    refundExternalTransaction: jest.fn().mockResolvedValue(undefined),
  };
  const subscriptions = {
    createSubscriptionCheckout: jest.fn().mockResolvedValue({ checkoutUrl: 'https://checkout.stripe.com/c/x', sessionId: 'cs_1' }),
  };
  const stripe = opts.stripe ?? {};
  const alert = jest.fn();
  const service = new PlayAltBillingService({
    prisma: db.prisma as any,
    redis: redis as any,
    getStripe: () => stripe as unknown as Stripe,
    isStripeConfigured: () => true,
    subscriptions: subscriptions as any,
    google: opts.google === false ? null : google,
    packageName: 'pl.eksiegowyai.twa',
    isFlagOn: () => opts.flag ?? true,
    frontendUrl: 'https://eksiegowyai.pl',
    alert,
    now: db.now,
  });
  return { service, db, redis, google, subscriptions, alert };
}

const playMeta = (tokenId?: string) => ({ playAltBilling: '1', userId: 'u1', ...(tokenId ? { playAltTokenId: tokenId } : {}) });

function invoice(overrides: Partial<Stripe.Invoice> & { meta?: Row } = {}): Stripe.Invoice {
  const { meta, ...rest } = overrides;
  return {
    id: 'in_1',
    subscription: 'sub_1',
    subscription_details: { metadata: meta ?? playMeta('tok_x') },
    billing_reason: 'subscription_create',
    total: 1499,
    tax: 280,
    currency: 'pln',
    customer_address: { country: 'PL' },
    status_transitions: { paid_at: 1765800000 },
    ...rest,
  } as unknown as Stripe.Invoice;
}

async function seedToken(db: ReturnType<typeof makeDb>, id = 'tok_x') {
  db.tokens.push({ id, userId: 'u1', externalTransactionToken: 'play-token', priceId: 'price_monthly', stripeCheckoutSessionId: 'cs_1', stripeSubscriptionId: null, usedAt: null });
}

// ---------------------------------------------------------------------------

describe('isEnabled / canReport', () => {
  it('is enabled only with the flag, Google credentials and Stripe', () => {
    expect(makeService().service.isEnabled()).toBe(true);
    expect(makeService({ flag: false }).service.isEnabled()).toBe(false);
    expect(makeService({ google: false }).service.isEnabled()).toBe(false);
  });

  it('reports whenever Google credentials exist, even with the flag off', () => {
    expect(makeService({ flag: false }).service.canReport()).toBe(true);
    expect(makeService({ google: false }).service.canReport()).toBe(false);
  });
});

describe('createIntent / createCheckout', () => {
  it('stores a hashed, 10-minute nonce and returns it once', async () => {
    const { service, redis } = makeService();
    const { nonce, expiresAt } = await service.createIntent('u1', 'price_monthly');

    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(expiresAt).toBe('2026-12-15T12:10:00.000Z');
    expect(redis.setEx).toHaveBeenCalledWith(nonceKey(nonce), 600, JSON.stringify({ userId: 'u1', priceId: 'price_monthly' }));
    expect(nonceKey(nonce)).not.toContain(nonce);
  });

  it('refuses when disabled, for a foreign price and for an active Stripe subscriber', async () => {
    await expect(makeService({ flag: false }).service.createIntent('u1', 'price_monthly')).rejects.toMatchObject({ code: 'disabled', status: 404 });
    await expect(makeService().service.createIntent('u1', 'price_cheap')).rejects.toMatchObject({ code: 'invalid_price', status: 400 });

    const { service, db } = makeService();
    Object.assign(db.users[0], { subscriptionPlan: 'pro', subscriptionStatus: 'active', stripeSubscriptionId: 'sub_web' });
    await expect(service.createIntent('u1', 'price_monthly')).rejects.toMatchObject({ code: 'already_subscribed', status: 409 });
  });

  it('a nonce opens exactly one checkout with Play metadata and the TWA return URLs', async () => {
    const { service, subscriptions, db } = makeService();
    const { nonce } = await service.createIntent('u1', 'price_yearly');

    const result = await service.createCheckout(nonce, 'play-token');

    expect(result).toEqual({ checkoutUrl: 'https://checkout.stripe.com/c/x' });
    expect(db.tokens).toHaveLength(1);
    expect(db.tokens[0]).toMatchObject({ userId: 'u1', externalTransactionToken: 'play-token', priceId: 'price_yearly', stripeCheckoutSessionId: 'cs_1' });
    expect(subscriptions.createSubscriptionCheckout).toHaveBeenCalledWith('u1', {
      priceId: 'price_yearly',
      successUrl: 'https://eksiegowyai.pl/chat?source=twa&billing=alt1&checkout=success',
      cancelUrl: 'https://eksiegowyai.pl/pricing?source=twa&billing=alt1&checkout=cancel',
      metadata: { playAltBilling: '1', playAltTokenId: db.tokens[0].id },
    });

    await expect(service.createCheckout(nonce, 'play-token')).rejects.toMatchObject({ code: 'nonce_invalid', status: 410 });
    expect(subscriptions.createSubscriptionCheckout).toHaveBeenCalledTimes(1);
  });

  it('an expired (absent) nonce is refused', async () => {
    const { service, subscriptions } = makeService();
    await expect(service.createCheckout('a'.repeat(64), 'play-token')).rejects.toBeInstanceOf(PlayAltBillingError);
    expect(subscriptions.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('a malformed token is refused without burning the nonce', async () => {
    const { service, redis } = makeService();
    const { nonce } = await service.createIntent('u1', 'price_monthly');

    await expect(service.createCheckout(nonce, '   ')).rejects.toMatchObject({ code: 'invalid_token' });
    await expect(service.createCheckout(nonce, 'x'.repeat(2049))).rejects.toMatchObject({ code: 'invalid_token' });
    expect(redis.store.has(nonceKey(nonce))).toBe(true);
  });

  it('re-checks the subscription at checkout time', async () => {
    const { service, db, subscriptions } = makeService();
    const { nonce } = await service.createIntent('u1', 'price_monthly');
    Object.assign(db.users[0], { subscriptionPlan: 'pro', subscriptionStatus: 'active', stripeSubscriptionId: 'sub_web' });

    await expect(service.createCheckout(nonce, 'play-token')).rejects.toMatchObject({ code: 'already_subscribed' });
    expect(subscriptions.createSubscriptionCheckout).not.toHaveBeenCalled();
  });
});

describe('webhooks: invoice.paid', () => {
  it('records and reports the first payment as initial with the token', async () => {
    const { service, db, google } = makeService();
    await seedToken(db);

    await service.handleInvoicePaid(invoice());

    expect(db.txs).toHaveLength(1);
    expect(db.txs[0]).toMatchObject({ kind: 'initial', externalTransactionId: 'inv_in_1', preTaxMinor: 1219, taxMinor: 280, status: 'reported', attempts: 1 });
    expect(db.tokens[0].usedAt).toEqual(db.now());
    expect(db.tokens[0].stripeSubscriptionId).toBe('sub_1');
    expect(google.createExternalTransaction).toHaveBeenCalledWith('pl.eksiegowyai.twa', 'inv_in_1', {
      originalPreTaxAmount: { priceMicros: '12190000', currency: 'PLN' },
      originalTaxAmount: { priceMicros: '2800000', currency: 'PLN' },
      transactionTime: new Date(1765800000 * 1000).toISOString(),
      recurringTransaction: { externalTransactionToken: 'play-token', externalSubscription: { subscriptionType: 'RECURRING' } },
      userTaxAddress: { regionCode: 'PL' },
    });
  });

  it('reports a renewal against the initial transaction, without the token', async () => {
    const { service, db, google } = makeService();
    await seedToken(db);
    await service.handleInvoicePaid(invoice());

    await service.handleInvoicePaid(invoice({ id: 'in_2', billing_reason: 'subscription_cycle', tax: null }));

    expect(db.txs[1]).toMatchObject({ kind: 'renewal', initialExternalTransactionId: 'inv_in_1', preTaxMinor: 1499, taxMinor: 0, status: 'reported' });
    const body = google.createExternalTransaction.mock.calls[1][2];
    expect(google.createExternalTransaction.mock.calls[1][1]).toBe('inv_in_2');
    expect(body.recurringTransaction).toEqual({ initialExternalTransactionId: 'inv_in_1', externalSubscription: { subscriptionType: 'RECURRING' } });
    expect(body.originalTaxAmount).toEqual({ priceMicros: '0', currency: 'PLN' });
  });

  it('records a renewal without an initial transaction as failed and alerts, without throwing', async () => {
    const { service, db, google, alert } = makeService();

    await service.handleInvoicePaid(invoice({ id: 'in_9', billing_reason: 'subscription_cycle', meta: playMeta() }));

    expect(db.txs[0]).toMatchObject({ kind: 'renewal', status: 'failed', lastError: expect.stringContaining('initial') });
    expect(google.createExternalTransaction).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('is idempotent on webhook retries', async () => {
    const { service, db, google } = makeService();
    await seedToken(db);
    await service.handleInvoicePaid(invoice());
    await service.handleInvoicePaid(invoice());

    expect(db.txs).toHaveLength(1);
    expect(google.createExternalTransaction).toHaveBeenCalledTimes(1);
  });

  it('skips zero-amount invoices; the first paid invoice then becomes the initial one', async () => {
    const { service, db, google } = makeService();
    await seedToken(db);

    await service.handleInvoicePaid(invoice({ total: 0, tax: 0 }));
    expect(db.txs).toHaveLength(0);

    await service.handleInvoicePaid(invoice({ id: 'in_2', billing_reason: 'subscription_cycle' }));
    expect(db.txs[0]).toMatchObject({ kind: 'initial', externalTransactionId: 'inv_in_2' });
    expect(google.createExternalTransaction.mock.calls[0][2].recurringTransaction.externalTransactionToken).toBe('play-token');
  });

  it('ignores invoices of web (non-Play) subscriptions', async () => {
    const { service, db } = makeService();
    await service.handleInvoicePaid(invoice({ meta: { userId: 'u1' } }));
    expect(db.txs).toHaveLength(0);
  });

  it('retrieves the subscription metadata when the invoice does not carry it', async () => {
    const retrieve = jest.fn().mockResolvedValue({ metadata: playMeta('tok_x') });
    const { service, db } = makeService({ stripe: { subscriptions: { retrieve } } });
    await seedToken(db);

    await service.handleInvoicePaid(invoice({ subscription_details: null }));

    expect(retrieve).toHaveBeenCalledWith('sub_1');
    expect(db.txs[0].kind).toBe('initial');
  });

  it('keeps the row failed when Google errors, and treats 409 ALREADY_EXISTS as reported', async () => {
    const { service, db, google } = makeService();
    await seedToken(db);
    google.createExternalTransaction.mockRejectedValueOnce(new GooglePlayApiError(500, 'INTERNAL', 'boom'));

    await service.handleInvoicePaid(invoice());
    expect(db.txs[0]).toMatchObject({ status: 'failed', attempts: 1, lastError: expect.stringContaining('500') });

    google.createExternalTransaction.mockResolvedValueOnce({ alreadyExisted: true });
    await service.reportPending();
    expect(db.txs[0]).toMatchObject({ status: 'reported', attempts: 2, lastError: null });
  });

  it('links the subscription to the token on checkout.session.completed', async () => {
    const { service, db } = makeService();
    await seedToken(db);
    await service.handleStripeEvent({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_1', subscription: 'sub_1', metadata: playMeta('tok_x') } },
    } as unknown as Stripe.Event);
    expect(db.tokens[0].stripeSubscriptionId).toBe('sub_1');
  });
});

describe('webhooks: charge.refunded', () => {
  async function paidService(refunds: Row[]) {
    const list = jest.fn().mockResolvedValue({ data: refunds });
    const ctx = makeService({ stripe: { refunds: { list } } });
    await seedToken(ctx.db);
    await ctx.service.handleInvoicePaid(invoice());
    return { ...ctx, list };
  }
  const charge = (amount = 1499) => ({ id: 'ch_1', invoice: 'in_1', amount }) as unknown as Stripe.Charge;

  it('reports a full refund', async () => {
    const { service, db, google, list } = await paidService([{ id: 're_1', amount: 1499, currency: 'pln', status: 'succeeded', created: 1765900000 }]);

    await service.handleChargeRefunded(charge());

    expect(list).toHaveBeenCalledWith({ charge: 'ch_1', limit: 100 });
    expect(db.txs[1]).toMatchObject({ kind: 'refund', externalTransactionId: 'rf_re_1', refundedExternalTransactionId: 'inv_in_1', fullRefund: true, status: 'reported' });
    expect(google.refundExternalTransaction).toHaveBeenCalledWith('pl.eksiegowyai.twa', 'inv_in_1', {
      refundTime: new Date(1765900000 * 1000).toISOString(),
      fullRefund: {},
    });
  });

  it('reports a partial refund with the proportional pre-tax amount', async () => {
    const { service, db, google } = await paidService([{ id: 're_2', amount: 500, currency: 'pln', status: 'succeeded', created: 1765900000 }]);

    await service.handleChargeRefunded(charge());

    // 500 * 1219 / 1499 = 406.6 → 407 pre-tax, 93 tax
    expect(db.txs[1]).toMatchObject({ fullRefund: false, preTaxMinor: 407, taxMinor: 93 });
    expect(google.refundExternalTransaction).toHaveBeenCalledWith('pl.eksiegowyai.twa', 'inv_in_1', {
      refundTime: new Date(1765900000 * 1000).toISOString(),
      partialRefund: { refundPreTaxAmount: { priceMicros: '4070000', currency: 'PLN' }, refundId: 'rf_re_2' },
    });
  });

  it('skips pending refunds, refunds of non-Play invoices, and retries idempotently', async () => {
    const { service, db, google } = await paidService([
      { id: 're_p', amount: 100, currency: 'pln', status: 'pending', created: 1765900000 },
      { id: 're_3', amount: 100, currency: 'pln', status: 'succeeded', created: 1765900000 },
    ]);
    await service.handleChargeRefunded(charge());
    await service.handleChargeRefunded(charge());
    await service.handleChargeRefunded({ id: 'ch_web', invoice: 'in_web', amount: 1499 } as unknown as Stripe.Charge);

    expect(db.txs.filter((t) => t.kind === 'refund').map((t) => t.externalTransactionId)).toEqual(['rf_re_3']);
    expect(google.refundExternalTransaction).toHaveBeenCalledTimes(1);
  });

  it('defers a refund until the refunded payment is reported', async () => {
    const list = jest.fn().mockResolvedValue({ data: [{ id: 're_1', amount: 1499, currency: 'pln', status: 'succeeded', created: 1765900000 }] });
    const { service, db, google } = makeService({ stripe: { refunds: { list } } });
    await seedToken(db);
    google.createExternalTransaction.mockRejectedValueOnce(new Error('network'));
    await service.handleInvoicePaid(invoice());

    await service.handleChargeRefunded(charge());
    expect(db.txs[1]).toMatchObject({ status: 'pending', attempts: 0 });
    expect(google.refundExternalTransaction).not.toHaveBeenCalled();

    await service.reportPending();
    expect(db.txs.map((t) => t.status)).toEqual(['reported', 'reported']);
  });
});

describe('reportPending', () => {
  it('reports initial before renewals before refunds, whatever the creation order', async () => {
    const { service, db, google } = makeService();
    await seedToken(db);
    const base = { currency: 'PLN', regionCode: 'PL', transactionTime: db.now(), stripeSubscriptionId: 'sub_1', preTaxMinor: 100, taxMinor: 23 };
    const upsert = (create: Row) => db.prisma.playExternalTransaction.upsert({ where: { externalTransactionId: create.externalTransactionId }, create: { ...base, ...create } });
    await upsert({ kind: 'refund', externalTransactionId: 'rf_a', refundedExternalTransactionId: 'inv_b', fullRefund: true });
    await upsert({ kind: 'renewal', externalTransactionId: 'inv_b', initialExternalTransactionId: 'inv_a' });
    await upsert({ kind: 'initial', externalTransactionId: 'inv_a', tokenId: 'tok_x' });

    const summary = await service.reportPending();

    expect(summary).toMatchObject({ reported: 3, failed: 0, deferred: 0 });
    expect(google.createExternalTransaction.mock.calls.map((c) => c[1])).toEqual(['inv_a', 'inv_b']);
    expect(google.refundExternalTransaction).toHaveBeenCalledWith('pl.eksiegowyai.twa', 'inv_b', expect.anything());
  });

  it('alerts once per hour about rows unreported for more than 12 h', async () => {
    const { service, db, google, alert } = makeService();
    await seedToken(db);
    google.createExternalTransaction.mockRejectedValue(new Error('down'));
    await service.handleInvoicePaid(invoice({ status_transitions: { paid_at: Math.floor(db.now().getTime() / 1000) - 13 * 3600 } } as any));

    const first = await service.reportPending();
    await service.reportPending();

    expect(first.overdue).toBe(1);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0].join('\n')).toContain('inv_in_1');
    expect(alert.mock.calls[0][0].join('\n')).not.toMatch(/1499|1219|play-token/);
  });

  it('does nothing without Google credentials', async () => {
    const { service, db } = makeService({ google: false });
    expect(await service.reportPending()).toEqual({ reported: 0, failed: 0, deferred: 0, overdue: 0 });
    expect(db.prisma.playExternalTransaction.findMany).not.toHaveBeenCalled();
  });
});

describe('request bodies', () => {
  const row = { preTaxMinor: 12190, taxMinor: 2800, currency: 'PLN', regionCode: 'PL', transactionTime: new Date('2026-12-15T10:00:00Z') };

  it('priceMicros = minor units * 10 000, as a string', () => {
    const body = buildCreateBody(row, { initialExternalTransactionId: 'inv_a' });
    expect(body.originalPreTaxAmount).toEqual({ priceMicros: '121900000', currency: 'PLN' });
    expect(body.originalTaxAmount).toEqual({ priceMicros: '28000000', currency: 'PLN' });
    expect(body.transactionTime).toBe('2026-12-15T10:00:00.000Z');
  });

  it('partial refund carries the pre-tax amount and our refund id', () => {
    expect(buildRefundBody({ ...row, fullRefund: false, preTaxMinor: 407, externalTransactionId: 'rf_x' })).toEqual({
      refundTime: '2026-12-15T10:00:00.000Z',
      partialRefund: { refundPreTaxAmount: { priceMicros: '4070000', currency: 'PLN' }, refundId: 'rf_x' },
    });
  });
});
