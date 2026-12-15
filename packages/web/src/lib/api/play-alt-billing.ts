import { apiClient } from './api-client';

/**
 * Google Play EEA alternative billing (Stripe inside the Play app).
 * See docs/GOOGLE_PLAY_ALT_BILLING.md.
 */

export interface PlayAltBillingStatus {
  enabled: boolean;
}

export interface PlayAltBillingIntent {
  /** Single-use, short-lived token handed to the native billing activity. */
  nonce: string;
  expiresAt: string;
}

/** Public: whether the backend can take Play alternative billing purchases. */
export const getPlayAltBillingStatus = async (): Promise<PlayAltBillingStatus> => {
  return apiClient.get<PlayAltBillingStatus>('/api/billing/play-alt/status', { skipAuth: true });
};

/**
 * Creates a purchase intent for the native bridge. No retries: each call mints
 * a nonce, and 409/503 answers must reach the user instead of being retried.
 */
export const createPlayAltBillingIntent = async (
  priceId: string
): Promise<PlayAltBillingIntent> => {
  return apiClient.post<PlayAltBillingIntent>(
    '/api/billing/play-alt/intent',
    { priceId },
    { retries: 0 }
  );
};
