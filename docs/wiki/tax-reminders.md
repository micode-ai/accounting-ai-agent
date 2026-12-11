# Tax Deadline Reminders

## What this is
Actionable reminders for Polish statutory tax deadlines (VAT, CIT, PIT, ZUS, PCC, dividends) plus the user's own custom reminders. The statutory calendar is wrapped in a **status layer**: users can mark items done, hide kinds that don't apply to them, add custom reminders, and deadlines tick themselves off as "paid" when the matching payment shows up in the AI Budget company account. Surfaces:
- **Telegram push** — linked users are DMed by the bot a configurable number of days before each due item.
- **Web Push** — same items, sent through `PushNotificationService` to users with push enabled.
- **Chat sidebar + dashboard list** — `packages/web/src/components/reminders/` (`ReminderList`, `ReminderRow`, `AddReminderForm`): checkbox, "not applicable to me" menu, "+ Reminder" form, confirm/reject for suggested payments.
- **AI chat tools** — `get_reminders`, `set_reminder_status`, `add_reminder`, `set_reminder_applicable`.
- **Actionable in chat** — an assistant answer that used any of these tools is flagged (`metadata.reminders`); web chat renders the live compact `ReminderList` under the last such answer only (shares the `['reminders', locale]` query with the sidebar, refreshed after each send). In Telegram, after the answer (private chats only) the bot sends one message with ✅/↩️ buttons for up to 8 open/suggested tax and custom items (`telegram-bot/reminder-actions.ts`); `callback_data` is a short token (`rem:d:`/`rem:o:`) stored in Redis for 7 days, and only the linked owner can tap it.

Deadline data itself still comes from `TaxCalendarService` (see [ai-chat](ai-chat.md) for the matching `get_tax_deadlines` AI tool).

## Entry points
- `packages/api/src/services/reminders/reminders.service.ts` — `RemindersService`: merged list, status/opt-out/hint/custom mutations, `dueForNotification()`. Singleton in `reminders.instance.ts`.
- `packages/api/src/services/reminders/payment-matcher.ts` — pure functions (`matchTaxPayments`, `parseOkrPeriod`) pairing deadlines with mirror expenses; no I/O, no clock.
- `packages/api/src/services/reminders/reminder-payment-sync.ts` — `ReminderPaymentSync`: loads deadlines + company-mirror expenses per scope, runs the matcher, writes `paid` / `suggested` rows. Singleton in `reminder-payment-sync.instance.ts` (null when AI Budget is not configured).
- `packages/api/src/services/reminders/custom-occurrences.ts` — expands a custom reminder into occurrence dates inside a window.
- `packages/api/src/routes/reminders.routes.ts` — `/api/reminders/*` (see below).
- `packages/api/src/services/ai-chat/tools/reminder.tools.ts` — the four AI tools.
- `packages/api/src/services/notifications/tax-deadline-reminder.service.ts` — `TaxDeadlineReminderService`: the hourly scheduler; reads due items from `RemindersService.dueForNotification()` and runs the daily payment sync first.
- `packages/api/src/services/notifications/tax-deadline-reminder.instance.ts` — singleton; constructed with `telegramBotService`, the push service, `remindersService` and `reminderPaymentSync`.
- `packages/api/src/index.ts` — calls `taxDeadlineReminderService.start()` at boot and wires `reminderPaymentSync.runForUser()` as the `afterCompanySync` hook of the AI Budget sync job.
- `packages/api/src/services/tax-calendar.service.ts` — `TaxCalendarService`; source of deadlines, `RULE_GROUPS` / `ruleGroupOf()` (slug → opt-out group) and `taxPeriodOf()` (period a deadline covers).
- `packages/api/src/routes/tax-calendar.routes.ts` — `/api/tax-calendar/*` (the older read-only calendar endpoints, unchanged).

## Key concepts
### Status layer
- **Stable item keys** — each list item has a key that status rows hang off. Tax deadlines use the calendar deadline id as-is (`<rule slug>-<YYYY>-<MM>-<statutory DD>`, e.g. `vat-7-2026-12-25`, built from the statutory month, not the weekend-shifted date; the design spec writes this as `tax:<deadline id>`, but the code uses the bare id with no `tax:` prefix). Custom reminders use `custom:<reminder uuid>:<YYYY-MM-DD>` (occurrence date, so each monthly repeat has its own status); wFirma terminarz entries use `wfirma-term:<term id>:<YYYY-MM-DD>`. The list is merged at read time; nothing is materialized per occurrence.
- **Scope** — statuses and opt-outs belong to the organization when the user's `orgMembershipStatus` is `active`, otherwise to the user (`resolveScope()`), so colleagues share "done" and "not applicable". **Custom reminders are always per user** (and so are their statuses). wFirma term statuses use the company scope.
- **Statuses** — `open` (default, no row), `done` (set manually by the user, source `manual`), `paid` (set by `ReminderPaymentSync`, source `ai_budget`, carries evidence), `suggested` (matcher found a probable but not certain payment; waits for the user). Un-marking a manual `done` deletes the row. Rejecting a suggestion or reopening an auto `paid` turns the row into `open` and remembers the expense id in `dismissedExpenseIds`, so the matcher never re-applies that evidence. A manual `done` always wins over later matches (the matcher only overwrites `open`, or upgrades `suggested` to `paid`).
- **Window** — the list defaults to 31 days back (overdue open items) to 45 days ahead; `from`/`to` override (max span enforced by the route). Items sort open first, then done/paid, by date.
- **Opt-out rule groups** — users hide a *kind*, not a slug: `vat-7`, `vat-ue`, `zus`, `pit-4` (PIT-4 + PIT-4R), `pit-8ar` (monthly + annual), `pit-11`, `cit` (CIT + CIT-8). Opted-out groups are dropped from the list, from notifications and from payment matching; the list response returns them in `hidden` so the UI can offer "show again".
- **Not-VAT-payer hint** — if wFirma company data reports `vatPayer = false` (and `vat-7` is not already hidden) the list returns the hint `not-vat-payer` once; dismissing it stores a `ReminderHint`. Nothing is hidden without the user confirming.
- **Custom reminders** — `CustomReminder` rows: title (1-120), optional note (max 500), first date, repeat `none` | `monthly` (day beyond month length falls on the month's last day; no weekend/holiday shifting). Deleting is soft (`deletedAt`).
- **wFirma terms** — shown as `kind: wfirma_term` when wFirma is connected; they can be marked done but not opted out. If wFirma is unreachable they are silently omitted. They are not included in notifications.

### Auto "paid" from AI Budget payments
`ReminderPaymentSync` considers only expenses from the **company-account mirror** (`getCompanyAccount` → `listMirrorExpenses`); for an organization scope it unions the company mirrors of its active members, de-duplicated by (accountId, externalId). Deadlines considered: last 60 / next 30 days, not opted out, not already `done`/`paid`. `matchTaxPayments()` then follows these rules:
1. **Form symbol + period → `paid`** — expense text (merchant + description) contains the rule's form symbol (VAT-7 / JPK_V7, VAT-UE, PIT-4(R), PIT-8AR, CIT(-8)). If the title carries an `/OKR/` period (`26M11` = month, `25R` = year) it must equal the deadline's period (`taxPeriodOf`); a disagreeing period blocks the match. An `/OKR/` that cannot be parsed downgrades the match to `suggested`.
2. **ZUS → `paid`** — text matches `ZUS`, `Zakład Ubezpieczeń Społecznych` or `DRA`, within the window of a ZUS deadline.
3. **Tax-office transfer without a form symbol → `suggested`** — text matches `Urząd Skarbowy` / `mikrorachunek` (or a bare `US` together with a `/TI/` or `/SFP/` micro-account marker); it is attached only to the nearest eligible deadline and never auto-paid.
- **Ambiguous → never paid** — anything that is not rule 1 or 2 stays a suggestion; the user confirms ("Looks like payment of VAT-7 — mark as paid?") or rejects it.
- **Declaration-only deadlines are excluded** — VAT-UE, PIT-11 and the annual PIT-4R / PIT-8AR carry no payment, so they are never matched.
- **Window and uniqueness** — an expense counts when dated 35 days before to 30 days after the deadline date; one expense satisfies at most one deadline and one deadline takes one expense (strongest rule first, then closest date).
- **Rejected suggestions are remembered** — `dismissedExpenseIds` on the status row are passed to the matcher as `blocked`.
- **When it runs** — (a) right after each 15-minute AI Budget company-account sync (`afterCompanySync` → `runForUser`), and (b) once a day at the start of `runDaily()` in the reminder scheduler (`runForAllConnected`), before notifications are built. Writes are guarded (`updateMany` with a status condition, `P2002` ignored) so concurrent runs and user edits don't clobber each other.
- **Privacy** — only company-account mirror data is read; private/other-business AI Budget data is never used. Stored evidence is limited to account id, expense id, amount, currency, date and the first 140 characters of the matched text. Logs contain scope and counts only, never expense text or amounts.

### Notifications (scheduler)
- **Hourly tick, once-a-day send** — `start()` runs `tick()` immediately and then every hour (`CHECK_INTERVAL_MS = 1h`). `tick()` is a no-op unless the current hour equals `TAX_REMINDER_HOUR` (env, default `9`).
- **Per-day dedup via Redis** — before sending, the day is marked with key `tax:reminders:sent:<YYYY-MM-DD>` (TTL 25h) so a restart or a second tick within the hour can't double-send.
- **Channel gating** — `tick()` returns early only if neither the Telegram bot is initialized nor push is enabled; each channel is attempted independently.
- **Per-user lead time** — Telegram: `TelegramLink` rows with `reminderEnabled = true` and their `reminderLeadDays`; Web Push: users with `pushRemindersEnabled`, a subscription and `pushReminderLeadDays`. A user is notified for items due in *exactly* that many days.
- **What is sent** — `RemindersService.dueForNotification(userId, targetDate, locale)`: tax and custom items (including monthly repeats) on the target date, taken from the user's merged list, so items that are `done` or `paid` and opted-out groups are skipped, and a colleague's earlier "done" suppresses the push (statuses are read at send time). Items still `suggested` are included, since the payment has not been confirmed.
- **Localized message** — rendered in the user's `locale` (pl/en/ru); Telegram via `telegramBotService.sendProactiveMessage()`.

## REST endpoints (`/api/reminders`, JWT required, Zod-validated)
- `GET /` — merged list `{ items, hidden, hints }` (query: `locale`, `from`, `to`).
- `PUT /items/:key/status` — body `{ status: 'done' | 'open' }`.
- `POST /items/:key/suggestion` — body `{ action: 'confirm' | 'reject' }`; 400 if the item has no pending suggestion.
- `PUT /rules/:ruleGroup/opt-out` — body `{ optedOut: boolean }` (hide/show a rule group).
- `POST /hints/:hintKey/dismiss` — dismiss a one-time hint (`not-vat-payer`).
- `POST /custom`, `PATCH /custom/:id`, `DELETE /custom/:id` — custom reminders (201 on create, 404 if not owned).

## AI tools (`reminder.tools.ts`)
- `get_reminders` — merged list with statuses and keys (default window: overdue 31 days to 30 days ahead; `daysAhead` 1-90).
- `set_reminder_status` — `done` / `open` for a key from `get_reminders`.
- `add_reminder` — creates a custom reminder (title, date, repeat, note); the default way to "remind me…". `add_term` stays for explicit wFirma terminarz requests.
- `set_reminder_applicable` — hide/show a rule group.

## Cross-references
- Part of: [telegram-bot](telegram-bot.md) for the Telegram channel; the scheduler itself lives in `services/notifications/`.
- Talks to: `tax-calendar` (`TaxCalendarService`) for deadline data and rule groups/periods.
- Talks to: AI Budget (`AiBudgetAccountsService.getCompanyAccount`, `AiBudgetRepository.listMirrorExpenses`) for payment evidence; see `docs/AI_BUDGET_INTEGRATION.md`.
- Talks to: wFirma (terms, `vatPayer`) via the wFirma service factory.
- Talks to: `database` — `ReminderStatus`, `ReminderRuleOptOut`, `ReminderHint`, `CustomReminder`, `TelegramLink.reminderEnabled` / `reminderLeadDays`, `User.pushRemindersEnabled` / `pushReminderLeadDays`.
- Talks to: Redis — per-day send dedup.
- Related contracts: `docs/contracts/telegram-tax-deadline-reminders.md`, `docs/contracts/tax-calendar-upcoming.md`.
- Design: `docs/superpowers/specs/2026-12-10-reminders-status-design.md`.

## Where to look first
`reminders.service.ts` — read `list()` to see how calendar, custom items, terms and statuses merge. For the scheduler, `tax-deadline-reminder.service.ts`: `tick()` → `runDaily()` → `processUserReminder()`. For auto-paid, `payment-matcher.ts` (rules) then `reminder-payment-sync.ts` (I/O and guarded writes).

## Gotchas
- `TelegramLink.reminderEnabled` / `reminderLeadDays` are read via a `TelegramLinkWithReminders` cast because the generated Prisma client may lag the migration — the cast should be removed after `prisma generate`.
- The matcher is conservative by design: a wrong "paid" (e.g. a PIT-4 transfer ticking VAT-7) is worse than a missed one, so only a form symbol (with matching period) or ZUS can mark `paid`.
- Overdue open items drop off the list 31 days after their date.
