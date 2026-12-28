# Account deletion

Google Play requires apps that let users create an account to offer account deletion both
in the app and through a public web URL. We implement "delete account" as **anonymize + purge**.

- In-app: profile window (person icon in the header, on mobile the ⋮ menu → profile) → **Delete account**
  (`packages/web/src/components/profile/DeleteAccountModal.tsx`).
- Public URL (Play Console "account deletion URL"): `https://eksiegowyai.pl/delete-account`
  (`packages/web/src/app/delete-account/`), no auth; also linked from the privacy policy (section "Your rights").
- Email requests go to the controller contact from the privacy policy; handled manually within one month (Art. 12(3) GDPR).

## API

`DELETE /api/users/me` (JWT, rate limit 5 / 15 min). Body (Zod): `{ confirmEmail: string, password?: string }`.

| Status | `error` | Meaning |
|---|---|---|
| 200 | — | Deleted |
| 400 | `validation_error`, `email_mismatch`, `password_required` | Typed email differs (trimmed, case-insensitive) / password missing for a password account |
| 403 | `invalid_password` | Wrong password |
| 404 | `not_found` | Already deleted |
| 409 | `org_admin_has_members` | Only active admin of an org that still has active members: promote someone first |
| 502 | `billing_cancel_failed` | Stripe could not cancel the subscription; **nothing was deleted** |

The audit-log middleware skips `/api/users/me` (the body holds the typed email and password);
the service writes its own entry `user.account.selfDelete` with only the user id.

## What the service does (`services/account-deletion/AccountDeletionService`)

1. Verifies the typed email and (if `passwordHash` is set) the password.
2. Organization check: an active admin with other active members is refused unless another active admin remains.
3. **Stripe first**: an active `stripeSubscriptionId` is cancelled immediately (`subscriptions.cancel`, no period-end grace).
   On failure the deletion aborts with 502 before any data changes: we never delete an account we cannot stop charging
   (the user could no longer log in to manage it). The cancellation is persisted right away, so a retry does not cancel twice.
4. AI Budget: the regular user disconnect (`AiBudgetOAuthService.disconnect`: remote `/oauth/revoke`, mirror and caches cleared).
   A failed remote revoke is logged; the connection row is deleted anyway.
5. One DB transaction:
   - deletes conversations owned by the user, except chats shared with an org that still has other active members;
   - deletes AIMemory, AIToolUsage, UserApiCredentials, WFirmaCache, TelegramLink, PushSubscription, UserPromptShortcut,
     CustomReminder, AiBudgetConnection (cascade), all KSeF rows (config, certificates, sessions, statuses/UPO, contractors);
   - deletes personal-scope (`scopeType = user`) ReminderStatus / ReminderRuleOptOut / ReminderHint / HrCheckState / FinancialStatement;
   - deletes personal HR (`Employee` and `HrImport` with `organizationId = null`); unlinks `Employee.linkedUserId` everywhere;
   - **last active member of an org**: the organization is deleted with all its data (org-scope reminders, HR check state,
     financial statements, shared chats; employees, HR imports and org prompt shortcuts cascade). Pending/rejected join
     requests are released. This is the same rule as `leaveOrganization` and the admin hard delete: an emptied organization
     never keeps salary data, and an orphaned org could otherwise be claimed by anyone typing the same company name;
   - scrubs the user's AuditLog rows (`changes`, `ip`, `userAgent` → null; action, entity and time stay);
   - anonymizes the User row: `email = deleted-<uuid>@deleted.invalid`, names, password, googleId/githubId, wfirmaConfig nulled,
     referral code regenerated (the old code stops working), `referredByCode` null, org detached, `deletedAt = now()`;
   - writes the PII-free audit entry.
6. Drops the Redis refresh token.

### Kept on purpose

- The User row itself (anonymized): FK integrity for referrals, audit entries, org-shared rows and billing.
- `stripeCustomerId`: links Stripe payment history/invoices, which must be kept 5 years from the end of the tax year.
  No personal data stays on our side for it; the Stripe customer object is managed in Stripe.
- `PlayExternalTransaction` rows (Play alternative billing reports to Google): financial records, kept; they hold
  no personal data beyond the user id and amounts. `PlayAltBillingToken` rows are deleted with the user unless a
  transaction still has to be reported with that token; the report job deletes them once it is reported.
- Org data when the org still has other active members (shared chats, org HR, statements, reminder state).
- wFirma documents and KSeF invoices live in the user's own wFirma account and the MF system, not with us.

## Sessions

- `authenticateToken` rejects a user with `deletedAt` (401 `Account deleted`) even with a still-valid 15-min access token;
  `optionalAuth` treats such a user as anonymous.
- `refreshToken`, `login` and Google OAuth refuse a user with `deletedAt` (this also covers admin soft-deleted users).
  Self-deletion nulls email and `googleId`, so signing in again with the same Google account creates a fresh, empty account.
