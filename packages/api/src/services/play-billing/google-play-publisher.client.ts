/**
 * Minimal Google Play Developer API client for alternative billing (EEA) external transactions.
 *
 * Auth: service-account JWT (RS256) exchanged for an OAuth access token with the androidpublisher scope.
 * Plain fetch, no googleapis dependency. Errors carry the HTTP status and Google's error status/message
 * only: never the access token, the assertion or the request body.
 */

import jwt from 'jsonwebtoken';

export const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
/** Refresh the access token this long before Google says it expires. */
const TOKEN_EXPIRY_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ERROR_MESSAGE_LENGTH = 300;

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface Money {
  /** Minor units * 10 000, as a decimal string (Google's int64 JSON encoding). */
  priceMicros: string;
  currency: string;
}

export interface CreateExternalTransactionBody {
  originalPreTaxAmount: Money;
  originalTaxAmount: Money;
  transactionTime: string;
  recurringTransaction: {
    externalTransactionToken?: string;
    initialExternalTransactionId?: string;
    externalSubscription: { subscriptionType: 'RECURRING' };
  };
  userTaxAddress: { regionCode: string };
}

export type RefundExternalTransactionBody =
  | { refundTime: string; fullRefund: Record<string, never> }
  | { refundTime: string; partialRefund: { refundPreTaxAmount: Money; refundId: string } };

export class GooglePlayApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly googleStatus: string | undefined,
    detail: string
  ) {
    super(`Google Play API ${httpStatus}${googleStatus ? ` ${googleStatus}` : ''}: ${detail}`.slice(0, MAX_ERROR_MESSAGE_LENGTH));
    this.name = 'GooglePlayApiError';
  }
}

/** Parses GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (base64 of the key JSON; raw JSON is accepted too). Null when unusable. */
export function parseServiceAccount(raw: string | undefined): ServiceAccountKey | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const json = value.startsWith('{') ? value : Buffer.from(value, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as Partial<ServiceAccountKey>;
    if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') return null;
    if (!parsed.client_email || !parsed.private_key.includes('PRIVATE KEY')) return null;
    return {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
      token_uri: typeof parsed.token_uri === 'string' ? parsed.token_uri : undefined,
    };
  } catch {
    return null;
  }
}

/** Minor currency units (grosze) → Google priceMicros string. 1 minor unit = 10 000 micros. */
export function minorToPriceMicros(minor: number): string {
  if (!Number.isInteger(minor) || minor < 0) throw new Error('Amount must be a non-negative integer of minor units');
  return (BigInt(minor) * 10_000n).toString();
}

type FetchLike = typeof fetch;

export class GooglePlayPublisherClient {
  private accessToken: { value: string; expiresAt: number } | null = null;
  private tokenRequest: Promise<string> | null = null;

  constructor(
    private readonly key: ServiceAccountKey,
    private readonly fetchImpl: FetchLike = (...args) => fetch(...args),
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Creates (reports) an external transaction. 409 ALREADY_EXISTS counts as success: the id is ours and deterministic. */
  async createExternalTransaction(
    packageName: string,
    externalTransactionId: string,
    body: CreateExternalTransactionBody
  ): Promise<{ alreadyExisted: boolean }> {
    const url =
      `${API_BASE}/applications/${encodeURIComponent(packageName)}/externalTransactions` +
      `?externalTransactionId=${encodeURIComponent(externalTransactionId)}`;
    const res = await this.authorizedPost(url, body);
    if (res.ok) return { alreadyExisted: false };
    const error = await toApiError(res);
    if (res.status === 409) return { alreadyExisted: true };
    throw error;
  }

  /** Refunds (fully or partially) a previously reported external transaction. */
  async refundExternalTransaction(
    packageName: string,
    externalTransactionId: string,
    body: RefundExternalTransactionBody
  ): Promise<void> {
    const url =
      `${API_BASE}/applications/${encodeURIComponent(packageName)}` +
      `/externalTransactions/${encodeURIComponent(externalTransactionId)}:refund`;
    const res = await this.authorizedPost(url, body);
    if (!res.ok) throw await toApiError(res);
  }

  private async authorizedPost(url: string, body: unknown): Promise<Response> {
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // A revoked/rotated token: drop it so the next attempt fetches a fresh one.
    if (res.status === 401) this.accessToken = null;
    return res;
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt - TOKEN_EXPIRY_MARGIN_MS > this.now()) {
      return this.accessToken.value;
    }
    // One exchange at a time; concurrent callers share it.
    if (!this.tokenRequest) {
      this.tokenRequest = this.fetchAccessToken().finally(() => {
        this.tokenRequest = null;
      });
    }
    return this.tokenRequest;
  }

  private async fetchAccessToken(): Promise<string> {
    const tokenUri = this.key.token_uri || DEFAULT_TOKEN_URI;
    const iat = Math.floor(this.now() / 1000);
    const assertion = jwt.sign(
      { iss: this.key.client_email, scope: ANDROID_PUBLISHER_SCOPE, aud: tokenUri, iat, exp: iat + 3600 },
      this.key.private_key,
      { algorithm: 'RS256' }
    );
    const res = await this.fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      // OAuth errors look like { error, error_description }; neither contains the assertion.
      const data = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
      throw new GooglePlayApiError(res.status, data.error, `token exchange failed${data.error_description ? `: ${data.error_description}` : ''}`);
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new GooglePlayApiError(res.status, undefined, 'token exchange returned no access_token');
    const expiresInMs = (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000;
    this.accessToken = { value: data.access_token, expiresAt: this.now() + expiresInMs };
    return data.access_token;
  }
}

async function toApiError(res: Response): Promise<GooglePlayApiError> {
  const data = (await res.json().catch(() => ({}))) as { error?: { status?: string; message?: string } };
  return new GooglePlayApiError(res.status, data.error?.status, data.error?.message ?? res.statusText ?? 'request failed');
}
