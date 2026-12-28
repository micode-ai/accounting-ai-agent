/** Error codes returned by /api/billing/play-alt. Messages never carry tokens, nonces or amounts. */
export type PlayAltBillingErrorCode =
  | 'disabled'
  | 'invalid_price'
  | 'already_subscribed'
  | 'nonce_invalid'
  | 'invalid_token'
  | 'user_not_found'
  | 'payment_not_configured';

const STATUS: Record<PlayAltBillingErrorCode, number> = {
  disabled: 404,
  invalid_price: 400,
  already_subscribed: 409,
  nonce_invalid: 410,
  invalid_token: 400,
  user_not_found: 404,
  payment_not_configured: 503,
};

const MESSAGE: Record<PlayAltBillingErrorCode, string> = {
  disabled: 'Play alternative billing is not enabled',
  invalid_price: 'Invalid price ID',
  already_subscribed: 'An active subscription already exists for this account',
  nonce_invalid: 'The purchase link is invalid or has expired, start the purchase again',
  invalid_token: 'externalTransactionToken must be a non-empty string of at most 2048 characters',
  user_not_found: 'User not found',
  payment_not_configured: 'Payment system is not configured',
};

export class PlayAltBillingError extends Error {
  readonly status: number;

  constructor(readonly code: PlayAltBillingErrorCode) {
    super(MESSAGE[code]);
    this.name = 'PlayAltBillingError';
    this.status = STATUS[code];
  }
}
