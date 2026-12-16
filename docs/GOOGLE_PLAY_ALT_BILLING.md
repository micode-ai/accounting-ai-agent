# Google Play: Stripe payments under EEA alternative billing

Status (2026-12-16): **live in production**. Enrollment approved, Poland
opted in as "Alternative billing only", `PLAY_ALT_BILLING_ENABLED=true`, Play
Developer API credentials configured on the server, Stripe refund events
subscribed, the reporting job running, and app 1.1.0 (versionCode 2, with the
bridge) live in production. The request format was validated with a dry run
using a fake token (Google answered `external_transaction_token is invalid`,
so authentication passed and the request reached token validation); a GET of a
nonexistent external transaction returned 404, not 403, which confirms the
service account is authorized. Still to observe: the first real purchase and its
report to Google. This is phase 2 of [GOOGLE_PLAY.md](GOOGLE_PLAY.md).

The Play app (`pl.eksiegowyai.twa`, Poland only) sells the Pro subscription
through Stripe, not Google Play Billing, under Google's
**alternative billing (EEA), without user choice**. Installs still on 1.0.0
(versionCode 1, no bridge) keep every purchase CTA hidden (`usePlayApp`, see
GOOGLE_PLAY.md) until they update.

## Google requirements (checked 2026-12-15)

- Enrollment: Play Console > Manage account > Alternative billing > Enroll >
  "Alternative billing / European Economic Area (EEA)". Steps: choose
  programs, confirm info, set up invoicing (Google invoices the service fee).
  Then opt the app in for Poland.
- Service fee for auto-renewing subscriptions: 10% (from 2026-06-30).
- Play Billing Library with the alternative-billing-only API (6.2.1+; still
  present and not deprecated in 9.2.1, which we use; 7.x is past its deadline).
- Before **every** purchase flow the app calls, in this order:
  1. `BillingClient.newBuilder(ctx).enableAlternativeBillingOnly().build()` + `startConnection`
  2. `isAlternativeBillingOnlyAvailableAsync` → continue only on `OK`
  3. `showAlternativeBillingOnlyInformationDialog(activity, …)` → continue only on `OK`
  4. `createAlternativeBillingOnlyReportingDetailsAsync` → `externalTransactionToken`
- Every transaction is reported to Google within **24 hours** with the Play
  Developer API `externaltransactions.createexternaltransaction`
  (service account with "Manage orders and subscriptions"):
  - first payment of a subscription: `recurringTransaction.externalTransactionToken`
    + `externalSubscription.subscriptionType = RECURRING`;
  - renewals: new `externalTransactionId`, `recurringTransaction.initialExternalTransactionId`
    = the first one, no token;
  - refunds: `externaltransactions.refundexternaltransaction` on the
    transaction of that period (full or partial pre-tax amount).
  - amounts: `originalPreTaxAmount` / `originalTaxAmount` (`priceMicros`,
    `currency`), `transactionTime`, `userTaxAddress.regionCode`.
- We handle support, refunds and disputes ourselves.

Sources: developer.android.com/google/play/billing/alternative,
…/alternative/alternative-billing-without-user-choice-in-app,
…/alternative/backend, …/deprecation-faq;
support.google.com/googleplay/android-developer/answer/12348241.

## Flow

```
Web (TWA, Play app with billing capability)        Backend                         Android (native)
-------------------------------------------        -------                         ----------------
"Subscribe" ──POST /api/billing/play-alt/intent──▶ nonce (Redis, 10 min,
                                                   userId+priceId, single use)
navigate intent://alt-billing?nonce=…  ─────────────────────────────────────────▶ AltBillingActivity
                                                                                   connect, available?,
                                                                                   info dialog, token
                                                   ◀──POST /api/billing/play-alt/checkout {nonce, token}
                                                   GETDEL nonce, store token,
                                                   Stripe Checkout session
                                                   (metadata playAltBilling=1) ──▶ open checkout URL
                                                                                   in a Custom Tab
Stripe success_url (https://eksiegowyai.pl/…, app link) returns to the TWA
                                                   Stripe webhooks:
                                                   invoice.paid → report initial / renewal
                                                   charge.refunded → report refund
                                                   job every 10 min retries unreported rows,
                                                   alerts when a row nears 24 h
```

- The nonce, not a JWT, authorizes the native call: the activity never sees
  the user's session. It is single use (GETDEL) and expires in 10 minutes.
- Capability: app builds with the bridge start at `/chat?source=twa&billing=alt1`.
  The web shows purchase UI in the Play app only when that capability is
  present **and** `GET /api/billing/play-alt/status` says enabled
  (`PLAY_ALT_BILLING_ENABLED=true` and Google credentials configured).
  Older installs (versionCode 1) keep purchase UI hidden.
- Web (non-Play) checkout is unchanged and never reported to Google.

## Backend pieces

- `PlayAltBillingToken`: one row per checkout attempt (userId, token, priceId,
  Stripe session/subscription ids, used for the first report).
- `PlayExternalTransaction`: one row per reported event (initial, renewal,
  refund): `externalTransactionId` (unique, derived from the Stripe invoice /
  refund id so webhook retries are idempotent), `initialExternalTransactionId`,
  amounts in grosze, currency, region, status `pending | reported | failed`,
  attempts, lastError, reportedAt.
- Google client: service-account JWT (RS256) → OAuth token
  (`https://www.googleapis.com/auth/androidpublisher`), plain `fetch`, no new
  dependency. Env: `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (base64 JSON),
  `GOOGLE_PLAY_PACKAGE_NAME=pl.eksiegowyai.twa`, `PLAY_ALT_BILLING_ENABLED`.
- Logs never contain tokens, amounts per user or emails.
- The report job and the webhook recording run whenever a valid service
  account key is set, even with `PLAY_ALT_BILLING_ENABLED=false`: switching
  off new purchases must not stop the 24 h reporting of renewals and refunds.
- Zero-amount invoices are not reported; if the first invoice is free, the
  first paid one is reported as the initial transaction with the token.
  Renewals and refunds wait (no attempt counted) until their parent is
  reported. Rows not reported 12 h after the transaction raise a Telegram
  alert (at most hourly).
- `/api/billing/play-alt/checkout` is excluded from the audit log (its body
  holds the nonce and the Play token).
- API responses use the usual envelope `{ success, data }`.

## Rollout

Done as of 2026-12-16: enrollment and the Poland opt-in, the service account key,
the Stripe refund events, versionCode 2 in production and the flag. Step 4 was done with a
deviation (see the note below it). Still open:
observing the first real purchase and its report to Google.

1. Enroll the developer account (owner accepts the terms and sets up
   invoicing) and opt the app in for Poland.
2. Google Cloud service account + Play Console "API access" link with
   "Manage orders and subscriptions"; key into `.env.production`.
3. Stripe webhook endpoint subscribes to `charge.refunded` and
   `charge.refund.updated` (besides the existing events).
4. Ship app versionCode 2 (bridge) to internal testing, test with a Stripe
   test-mode price, then production.
   Done differently: there is no Stripe test mode (live only). 1.1.0 was
   tested on the internal track on a real device: Google's alternative billing
   information dialog appeared and the app redirected to Stripe Checkout
   (live); the payment was cancelled on purpose, no real purchase was made.
5. Set `PLAY_ALT_BILLING_ENABLED=true`.

## Known behaviour

- Stripe Adaptive Pricing shows the price in the buyer's local currency (for
  example UAH). This is known and accepted: it is an account-wide Stripe setting
  shared with another product and is intentionally left on.
