/**
 * Google Play alternative billing (EEA, without user choice): Stripe checkout for the Play app and
 * reporting of every resulting transaction to Google within 24 h. See docs/GOOGLE_PLAY_ALT_BILLING.md.
 *
 * - createIntent (authenticated web) → single-use nonce in Redis (10 min).
 * - createCheckout (native app, nonce instead of a JWT) → stores the Play externalTransactionToken and
 *   opens a Stripe Checkout session tagged playAltBilling=1.
 * - Stripe webhooks record one PlayExternalTransaction per paid invoice / refund (ids derived from the
 *   Stripe ids, so retries are idempotent) and report it right away; a 10-minute job retries the rest.
 *
 * Logs carry ids, kinds and statuses only: never tokens, nonces, emails or amounts.
 */

import crypto from 'crypto';
import type Stripe from 'stripe';
import type {
  PlayAltBillingToken,
  PlayExternalTransaction,
  PrismaClient,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import type { RedisLike } from '../../lib/redis';
import { logger } from '../../utils/logger';
import { assertCheckoutPriceAllowed, type SubscriptionService } from '../subscription.service';
import {
  minorToPriceMicros,
  type CreateExternalTransactionBody,
  type GooglePlayPublisherClient,
  type RefundExternalTransactionBody,
  GooglePlayApiError,
} from './google-play-publisher.client';
import { PlayAltBillingError } from './play-alt-billing.errors';

export const NONCE_TTL_SECONDS = 600;
export const MAX_TOKEN_LENGTH = 2048;
export const MAX_REPORT_ATTEMPTS = 20;
/** Google wants every transaction within 24 h; alert well before that. */
export const OVERDUE_ALERT_AFTER_MS = 12 * 3600_000;
const OVERDUE_ALERT_DEDUPE_MS = 60 * 60_000;
const OVERDUE_ALERT_KEY = 'play-alt:alert:overdue';
const MAX_LAST_ERROR_LENGTH = 500;
const REPORT_BATCH_SIZE = 200;
const MISSING_INITIAL_ERROR = 'initial transaction missing for this subscription';

const KIND_ORDER: Record<PlayExternalTransaction['kind'], number> = { initial: 0, renewal: 1, refund: 2 };

export const nonceKey = (nonce: string): string =>
  `play-alt:nonce:${crypto.createHash('sha256').update(nonce).digest('hex')}`;

export interface PlayAltBillingDeps {
  prisma: PrismaClient;
  redis: Pick<RedisLike, 'setEx' | 'getDel' | 'setNxPx'>;
  getStripe: () => Stripe;
  isStripeConfigured: () => boolean;
  subscriptions: Pick<SubscriptionService, 'createSubscriptionCheckout'>;
  /** Null when GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is missing or unusable. */
  google: Pick<GooglePlayPublisherClient, 'createExternalTransaction' | 'refundExternalTransaction'> | null;
  packageName: string;
  /** PLAY_ALT_BILLING_ENABLED === 'true' (read on every call so tests / config reloads see changes). */
  isFlagOn: () => boolean;
  frontendUrl: string;
  /** Admin alert (Telegram); lines hold ids and counts only. */
  alert: (lines: string[]) => void;
  now?: () => Date;
}

export type ReportOutcome = 'reported' | 'failed' | 'deferred' | 'skipped';

interface NoncePayload {
  userId: string;
  priceId: string;
}

const ACTIVE_STATUSES: SubscriptionStatus[] = ['active', 'trialing', 'past_due'];

function hasActiveStripeSubscription(user: {
  subscriptionPlan: SubscriptionPlan;
  subscriptionStatus: SubscriptionStatus;
  stripeSubscriptionId: string | null;
}): boolean {
  return (
    user.subscriptionPlan === 'pro' && !!user.stripeSubscriptionId && ACTIVE_STATUSES.includes(user.subscriptionStatus)
  );
}

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === 'string' ? value : value?.id ?? null;

const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, MAX_LAST_ERROR_LENGTH);

export class PlayAltBillingService {
  private readonly now: () => Date;

  constructor(private readonly deps: PlayAltBillingDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Purchases in the Play app are offered only when this is true. */
  isEnabled(): boolean {
    return this.deps.isFlagOn() && this.deps.google !== null && this.deps.isStripeConfigured();
  }

  /**
   * Reporting runs whenever Google credentials are configured, even with the flag off: turning new
   * purchases off must not stop reporting renewals and refunds of existing Play subscriptions.
   */
  canReport(): boolean {
    return this.deps.google !== null;
  }

  // ---------------------------------------------------------------------------
  // Purchase flow
  // ---------------------------------------------------------------------------

  async createIntent(userId: string, priceId: string): Promise<{ nonce: string; expiresAt: string }> {
    if (!this.isEnabled()) throw new PlayAltBillingError('disabled');
    this.assertPrice(priceId);
    await this.assertCanSubscribe(userId);

    const nonce = crypto.randomBytes(32).toString('hex');
    const payload: NoncePayload = { userId, priceId };
    await this.deps.redis.setEx(nonceKey(nonce), NONCE_TTL_SECONDS, JSON.stringify(payload));
    const expiresAt = new Date(this.now().getTime() + NONCE_TTL_SECONDS * 1000).toISOString();

    logger.info('[PlayAltBilling] Intent created', { userId });
    return { nonce, expiresAt };
  }

  async createCheckout(nonce: string, externalTransactionToken: string): Promise<{ checkoutUrl: string }> {
    if (!this.isEnabled()) throw new PlayAltBillingError('disabled');
    // Validate before consuming the nonce: a malformed call must not burn a valid purchase link.
    if (
      typeof externalTransactionToken !== 'string' ||
      externalTransactionToken.trim().length === 0 ||
      externalTransactionToken.length > MAX_TOKEN_LENGTH
    ) {
      throw new PlayAltBillingError('invalid_token');
    }

    const payload = this.parseNonce(await this.deps.redis.getDel(nonceKey(nonce)));
    if (!payload) throw new PlayAltBillingError('nonce_invalid');

    const { userId, priceId } = payload;
    this.assertPrice(priceId);
    await this.assertCanSubscribe(userId);

    const token = await this.deps.prisma.playAltBillingToken.create({
      data: { userId, externalTransactionToken, priceId },
    });

    let checkout: { checkoutUrl: string; sessionId: string };
    try {
      checkout = await this.deps.subscriptions.createSubscriptionCheckout(userId, {
        priceId,
        successUrl: `${this.deps.frontendUrl}/chat?source=twa&billing=alt1&checkout=success`,
        cancelUrl: `${this.deps.frontendUrl}/pricing?source=twa&billing=alt1&checkout=cancel`,
        metadata: { playAltBilling: '1', playAltTokenId: token.id },
      });
    } catch (error) {
      throw this.mapCheckoutError(error);
    }

    await this.deps.prisma.playAltBillingToken.update({
      where: { id: token.id },
      data: { stripeCheckoutSessionId: checkout.sessionId },
    });

    logger.info('[PlayAltBilling] Checkout session created', { userId, tokenId: token.id, sessionId: checkout.sessionId });
    return { checkoutUrl: checkout.checkoutUrl };
  }

  private parseNonce(raw: string | null): NoncePayload | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<NoncePayload>;
      if (typeof parsed.userId !== 'string' || typeof parsed.priceId !== 'string') return null;
      return { userId: parsed.userId, priceId: parsed.priceId };
    } catch {
      return null;
    }
  }

  private assertPrice(priceId: string): void {
    if (!this.deps.isStripeConfigured()) throw new PlayAltBillingError('payment_not_configured');
    try {
      assertCheckoutPriceAllowed(priceId);
    } catch (error) {
      throw this.mapCheckoutError(error);
    }
  }

  private async assertCanSubscribe(userId: string): Promise<void> {
    const user = await this.deps.prisma.user.findUnique({
      where: { id: userId },
      select: { subscriptionPlan: true, subscriptionStatus: true, stripeSubscriptionId: true, deletedAt: true },
    });
    if (!user || user.deletedAt) throw new PlayAltBillingError('user_not_found');
    if (hasActiveStripeSubscription(user)) throw new PlayAltBillingError('already_subscribed');
  }

  private mapCheckoutError(error: unknown): Error {
    if (error instanceof PlayAltBillingError) return error;
    const message = (error as Error)?.message ?? '';
    if (message === 'Invalid price ID') return new PlayAltBillingError('invalid_price');
    if (message === 'User not found') return new PlayAltBillingError('user_not_found');
    if (message.includes('not configured')) return new PlayAltBillingError('payment_not_configured');
    // Archived / inactive price in Stripe: a configuration problem, same as the web checkout.
    const stripeError = error as { type?: string; param?: string };
    if (stripeError?.type === 'StripeInvalidRequestError' && stripeError.param?.startsWith('line_items')) {
      logger.error('[PlayAltBilling] Stripe price is inactive or invalid — check STRIPE_PRICE_PRO_* in Stripe');
      return new PlayAltBillingError('payment_not_configured');
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  // ---------------------------------------------------------------------------
  // Stripe webhooks
  // ---------------------------------------------------------------------------

  /**
   * Called for every verified Stripe event after the subscription handling. Throws only when the
   * transaction could not be recorded (e.g. database down), so the caller can ask Stripe to retry;
   * reporting failures to Google never throw (the row stays failed for the job).
   */
  async handleStripeEvent(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed':
        await this.handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session);
        break;
      case 'invoice.paid':
        await this.handleInvoicePaid(event.data.object as Stripe.Invoice);
        break;
      case 'charge.refunded':
        await this.handleChargeRefunded(event.data.object as Stripe.Charge);
        break;
      case 'charge.refund.updated': {
        // A refund that was pending when charge.refunded fired is reported once it succeeds.
        const refund = event.data.object as Stripe.Refund;
        const chargeId = idOf(refund.charge);
        if (refund.status === 'succeeded' && chargeId) {
          const charge = await this.deps.getStripe().charges.retrieve(chargeId);
          await this.handleChargeRefunded(charge);
        }
        break;
      }
      default:
        break;
    }
  }

  private async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    if (session.metadata?.playAltBilling !== '1') return;
    const tokenId = session.metadata.playAltTokenId;
    const subscriptionId = idOf(session.subscription);
    if (!tokenId || !subscriptionId) return;
    // updateMany: the token may be gone (account deleted meanwhile); never overwrite an existing link.
    await this.deps.prisma.playAltBillingToken.updateMany({
      where: { id: tokenId, stripeSubscriptionId: null },
      data: { stripeSubscriptionId: subscriptionId },
    });
    logger.info('[PlayAltBilling] Subscription linked to token', { tokenId, subscriptionId });
  }

  private async subscriptionMetadata(invoice: Stripe.Invoice, subscriptionId: string): Promise<Stripe.Metadata> {
    if (invoice.subscription_details) return invoice.subscription_details.metadata ?? {};
    if (typeof invoice.subscription === 'object' && invoice.subscription) return invoice.subscription.metadata ?? {};
    const subscription = await this.deps.getStripe().subscriptions.retrieve(subscriptionId);
    return subscription.metadata ?? {};
  }

  async handleInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
    const subscriptionId = idOf(invoice.subscription);
    if (!subscriptionId) return;
    const metadata = await this.subscriptionMetadata(invoice, subscriptionId);
    if (metadata.playAltBilling !== '1') return;

    const { prisma } = this.deps;
    const externalTransactionId = `inv_${invoice.id}`;

    const existing = await prisma.playExternalTransaction.findUnique({ where: { externalTransactionId } });
    if (existing) {
      if (existing.status !== 'reported') await this.reportRow(existing);
      return;
    }

    if (invoice.total <= 0) {
      // 100% coupon / free period: nothing was paid, nothing to report. The first paid invoice
      // becomes the initial transaction (see below).
      logger.info('[PlayAltBilling] Zero-amount invoice skipped', { invoiceId: invoice.id, subscriptionId });
      return;
    }

    const token = await this.findToken(metadata.playAltTokenId, subscriptionId);
    const initial = await prisma.playExternalTransaction.findFirst({
      where: { stripeSubscriptionId: subscriptionId, kind: 'initial' },
    });

    // Initial = the first paid invoice of the subscription (normally billing_reason subscription_create;
    // after a free first period it is the first paid renewal invoice, still carrying the token).
    const kind: PlayExternalTransaction['kind'] = !initial && token ? 'initial' : 'renewal';
    const missingInitial = kind === 'renewal' && !initial;
    if (kind === 'initial' && invoice.billing_reason !== 'subscription_create') {
      logger.info('[PlayAltBilling] First paid invoice is not subscription_create, reported as initial', {
        invoiceId: invoice.id,
        subscriptionId,
        billingReason: invoice.billing_reason,
      });
    }

    const tax = invoice.tax ?? 0;
    const paidAt = invoice.status_transitions?.paid_at;
    const userId = token?.userId ?? (await this.existingUserId(metadata.userId));

    const row = await prisma.playExternalTransaction.upsert({
      where: { externalTransactionId },
      create: {
        userId,
        tokenId: token?.id ?? null,
        kind,
        externalTransactionId,
        initialExternalTransactionId: kind === 'renewal' ? initial?.externalTransactionId ?? null : null,
        stripeSubscriptionId: subscriptionId,
        stripeInvoiceId: invoice.id,
        preTaxMinor: invoice.total - tax,
        taxMinor: tax,
        currency: invoice.currency.toUpperCase(),
        regionCode: (invoice.customer_address?.country || 'PL').toUpperCase(),
        transactionTime: paidAt ? new Date(paidAt * 1000) : this.now(),
        status: missingInitial ? 'failed' : 'pending',
        lastError: missingInitial ? MISSING_INITIAL_ERROR : null,
      },
      update: {},
    });

    if (kind === 'initial' && token) {
      await prisma.playAltBillingToken.update({
        where: { id: token.id },
        data: { usedAt: this.now(), ...(token.stripeSubscriptionId ? {} : { stripeSubscriptionId: subscriptionId }) },
      });
    }

    logger.info('[PlayAltBilling] Transaction recorded', { externalTransactionId, kind, subscriptionId });

    if (missingInitial) {
      logger.error('[PlayAltBilling] Renewal without an initial transaction', { externalTransactionId, subscriptionId });
      this.deps.alert([
        'Renewal recorded without an initial transaction (cannot be reported until fixed).',
        `Transaction: ${externalTransactionId}`,
        `Subscription: ${subscriptionId}`,
      ]);
      return;
    }

    await this.reportRow(row);
  }

  private async findToken(tokenId: string | undefined, subscriptionId: string): Promise<PlayAltBillingToken | null> {
    const { prisma } = this.deps;
    if (tokenId) {
      const byId = await prisma.playAltBillingToken.findUnique({ where: { id: tokenId } });
      if (byId) return byId;
    }
    return prisma.playAltBillingToken.findUnique({ where: { stripeSubscriptionId: subscriptionId } });
  }

  /** The FK must point at an existing user; a hard-deleted one leaves the record without a user. */
  private async existingUserId(userId: string | undefined): Promise<string | null> {
    if (!userId) return null;
    const user = await this.deps.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    return user?.id ?? null;
  }

  async handleChargeRefunded(charge: Stripe.Charge): Promise<void> {
    const invoiceId = idOf(charge.invoice);
    if (!invoiceId) return;

    const { prisma } = this.deps;
    const parent = await prisma.playExternalTransaction.findFirst({
      where: { stripeInvoiceId: invoiceId, kind: { in: ['initial', 'renewal'] } },
    });
    if (!parent) return; // not a Play alternative billing payment

    // Charge objects do not embed refunds by default (API >= 2022-11-15): list them.
    const refunds = await this.deps.getStripe().refunds.list({ charge: charge.id, limit: 100 });
    for (const refund of refunds.data) {
      if (refund.status !== 'succeeded') continue;
      const externalTransactionId = `rf_${refund.id}`;
      const existing = await prisma.playExternalTransaction.findUnique({ where: { externalTransactionId } });
      if (existing) {
        if (existing.status !== 'reported') await this.reportRow(existing);
        continue;
      }

      const fullRefund = refund.amount >= charge.amount;
      const parentGross = parent.preTaxMinor + parent.taxMinor;
      let preTaxMinor: number;
      let taxMinor: number;
      if (fullRefund) {
        preTaxMinor = parent.preTaxMinor;
        taxMinor = parent.taxMinor;
      } else {
        preTaxMinor = parentGross > 0 ? Math.round((refund.amount * parent.preTaxMinor) / parentGross) : 0;
        preTaxMinor = Math.min(Math.max(preTaxMinor, 0), parent.preTaxMinor);
        taxMinor = Math.max(refund.amount - preTaxMinor, 0);
      }

      const row = await prisma.playExternalTransaction.upsert({
        where: { externalTransactionId },
        create: {
          userId: parent.userId,
          tokenId: null,
          kind: 'refund',
          externalTransactionId,
          refundedExternalTransactionId: parent.externalTransactionId,
          stripeSubscriptionId: parent.stripeSubscriptionId,
          stripeInvoiceId: invoiceId,
          stripeRefundId: refund.id,
          fullRefund,
          preTaxMinor,
          taxMinor,
          currency: refund.currency.toUpperCase(),
          regionCode: parent.regionCode,
          transactionTime: new Date(refund.created * 1000),
          status: 'pending',
        },
        update: {},
      });
      logger.info('[PlayAltBilling] Refund recorded', {
        externalTransactionId,
        refundedExternalTransactionId: parent.externalTransactionId,
        fullRefund,
      });
      await this.reportRow(row);
    }
  }

  // ---------------------------------------------------------------------------
  // Reporting to Google
  // ---------------------------------------------------------------------------

  /**
   * Reports one row. Never throws. 'deferred' = waits for the transaction it depends on (initial for a
   * renewal, the refunded payment for a refund) to be reported first; no attempt is counted.
   */
  async reportRow(row: PlayExternalTransaction): Promise<ReportOutcome> {
    const { google } = this.deps;
    if (!google || row.status === 'reported') return 'skipped';
    try {
      if (row.kind === 'refund') {
        const parent = row.refundedExternalTransactionId
          ? await this.deps.prisma.playExternalTransaction.findUnique({
              where: { externalTransactionId: row.refundedExternalTransactionId },
            })
          : null;
        if (!parent) return await this.markFailed(row, 'refunded transaction not found');
        if (parent.status !== 'reported') return 'deferred';
        await google.refundExternalTransaction(this.deps.packageName, parent.externalTransactionId, buildRefundBody(row));
        return await this.markReported(row);
      }

      let body: CreateExternalTransactionBody;
      if (row.kind === 'initial') {
        const token = row.tokenId
          ? await this.deps.prisma.playAltBillingToken.findUnique({ where: { id: row.tokenId } })
          : null;
        if (!token) return await this.markFailed(row, 'externalTransactionToken not found');
        body = buildCreateBody(row, { externalTransactionToken: token.externalTransactionToken });
      } else {
        const initial = await this.resolveInitial(row);
        if (!initial) return await this.markFailed(row, MISSING_INITIAL_ERROR);
        if (initial.status !== 'reported') return 'deferred';
        body = buildCreateBody(row, { initialExternalTransactionId: initial.externalTransactionId });
      }

      const result = await google.createExternalTransaction(this.deps.packageName, row.externalTransactionId, body);
      if (result.alreadyExisted) {
        logger.info('[PlayAltBilling] Transaction already existed at Google', { externalTransactionId: row.externalTransactionId });
      }
      return await this.markReported(row);
    } catch (error) {
      try {
        return await this.markFailed(row, errorText(error), error);
      } catch (dbError) {
        logger.error('[PlayAltBilling] Could not store report failure', {
          externalTransactionId: row.externalTransactionId,
          error: errorText(dbError),
        });
        return 'failed';
      }
    }
  }

  /** The initial row of a renewal; fills initialExternalTransactionId when it was missing at record time. */
  private async resolveInitial(row: PlayExternalTransaction): Promise<PlayExternalTransaction | null> {
    const { prisma } = this.deps;
    if (row.initialExternalTransactionId) {
      return prisma.playExternalTransaction.findUnique({
        where: { externalTransactionId: row.initialExternalTransactionId },
      });
    }
    if (!row.stripeSubscriptionId) return null;
    const initial = await prisma.playExternalTransaction.findFirst({
      where: { stripeSubscriptionId: row.stripeSubscriptionId, kind: 'initial' },
    });
    if (initial) {
      await prisma.playExternalTransaction.update({
        where: { id: row.id },
        data: { initialExternalTransactionId: initial.externalTransactionId },
      });
    }
    return initial;
  }

  private async markReported(row: PlayExternalTransaction): Promise<ReportOutcome> {
    await this.deps.prisma.playExternalTransaction.update({
      where: { id: row.id },
      data: { status: 'reported', reportedAt: this.now(), attempts: { increment: 1 }, lastError: null },
    });
    logger.info('[PlayAltBilling] Transaction reported to Google', {
      externalTransactionId: row.externalTransactionId,
      kind: row.kind,
    });
    return 'reported';
  }

  private async markFailed(row: PlayExternalTransaction, lastError: string, error?: unknown): Promise<ReportOutcome> {
    await this.deps.prisma.playExternalTransaction.update({
      where: { id: row.id },
      data: { status: 'failed', attempts: { increment: 1 }, lastError: lastError.slice(0, MAX_LAST_ERROR_LENGTH) },
    });
    logger.warn('[PlayAltBilling] Reporting to Google failed', {
      externalTransactionId: row.externalTransactionId,
      kind: row.kind,
      attempt: row.attempts + 1,
      httpStatus: error instanceof GooglePlayApiError ? error.httpStatus : undefined,
      googleStatus: error instanceof GooglePlayApiError ? error.googleStatus : undefined,
      reason: error ? undefined : lastError,
    });
    return 'failed';
  }

  /**
   * Retries every unreported row (initial before renewals before refunds) and alerts when any row is
   * still unreported 12 h after its transaction time.
   */
  async reportPending(): Promise<{ reported: number; failed: number; deferred: number; overdue: number }> {
    const summary = { reported: 0, failed: 0, deferred: 0, overdue: 0 };
    if (!this.canReport()) return summary;
    const { prisma } = this.deps;

    const rows = await prisma.playExternalTransaction.findMany({
      where: { status: { in: ['pending', 'failed'] }, attempts: { lt: MAX_REPORT_ATTEMPTS } },
      orderBy: { createdAt: 'asc' },
      take: REPORT_BATCH_SIZE,
    });
    const ordered = [...rows].sort(
      (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.createdAt.getTime() - b.createdAt.getTime()
    );
    for (const row of ordered) {
      const outcome = await this.reportRow(row);
      if (outcome === 'reported') summary.reported++;
      else if (outcome === 'failed') summary.failed++;
      else if (outcome === 'deferred') summary.deferred++;
    }

    const cutoff = new Date(this.now().getTime() - OVERDUE_ALERT_AFTER_MS);
    const overdue = await prisma.playExternalTransaction.findMany({
      where: { status: { not: 'reported' }, transactionTime: { lt: cutoff } },
      select: { externalTransactionId: true, kind: true, attempts: true },
      orderBy: { transactionTime: 'asc' },
      take: 10,
    });
    summary.overdue = overdue.length;
    if (overdue.length > 0) {
      logger.error('[PlayAltBilling] Transactions unreported for more than 12 h', {
        externalTransactionIds: overdue.map((r) => r.externalTransactionId),
      });
      if (await this.deps.redis.setNxPx(OVERDUE_ALERT_KEY, '1', OVERDUE_ALERT_DEDUPE_MS)) {
        this.deps.alert([
          'Transactions unreported to Google for more than 12 h (deadline 24 h):',
          ...overdue.map((r) => `${r.externalTransactionId} (${r.kind}, attempts ${r.attempts})`),
        ]);
      }
    }

    await this.purgeTokensOfDeletedUsers();

    if (summary.reported || summary.failed) logger.info('[PlayAltBilling] Pending reports processed', summary);
    return summary;
  }

  /** Account deletion keeps a token only until its first payment is reported; drop it afterwards. */
  private async purgeTokensOfDeletedUsers(): Promise<void> {
    try {
      const { count } = await this.deps.prisma.playAltBillingToken.deleteMany({
        where: { user: { deletedAt: { not: null } }, transactions: { none: { status: { not: 'reported' } } } },
      });
      if (count > 0) logger.info('[PlayAltBilling] Tokens of deleted accounts purged', { count });
    } catch (error) {
      logger.warn('[PlayAltBilling] Token purge failed', { error: errorText(error) });
    }
  }
}

const money = (minor: number, currency: string) => ({ priceMicros: minorToPriceMicros(minor), currency });

export function buildCreateBody(
  row: Pick<PlayExternalTransaction, 'preTaxMinor' | 'taxMinor' | 'currency' | 'transactionTime' | 'regionCode'>,
  link: { externalTransactionToken: string } | { initialExternalTransactionId: string }
): CreateExternalTransactionBody {
  return {
    originalPreTaxAmount: money(row.preTaxMinor, row.currency),
    originalTaxAmount: money(row.taxMinor, row.currency),
    transactionTime: row.transactionTime.toISOString(),
    recurringTransaction: { ...link, externalSubscription: { subscriptionType: 'RECURRING' } },
    userTaxAddress: { regionCode: row.regionCode },
  };
}

export function buildRefundBody(
  row: Pick<PlayExternalTransaction, 'fullRefund' | 'preTaxMinor' | 'currency' | 'transactionTime' | 'externalTransactionId'>
): RefundExternalTransactionBody {
  const refundTime = row.transactionTime.toISOString();
  if (row.fullRefund) return { refundTime, fullRefund: {} };
  return {
    refundTime,
    partialRefund: { refundPreTaxAmount: money(row.preTaxMinor, row.currency), refundId: row.externalTransactionId },
  };
}
