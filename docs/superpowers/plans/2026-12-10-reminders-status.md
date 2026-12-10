# Reminders Status Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tax deadlines and custom reminders users can mark done, hide by kind, add themselves, and that tick off automatically when the AI Budget company mirror shows the tax was paid.

**Architecture:** A status layer over the existing hard-coded `TaxCalendarService`: new Prisma tables (statuses, opt-outs, hints, custom reminders), a pure payment matcher, a `RemindersService` that merges tax deadlines + custom reminders + wFirma terms with statuses, REST routes, AI tools, notification filtering, and one shared web list component used in the chat sidebar and the dashboard.

**Tech Stack:** Express + Prisma + Zod + Jest (packages/api); Next.js 15 + React Query + Tailwind + Jest/RTL (packages/web).

**Spec:** `docs/superpowers/specs/2026-12-10-reminders-status-design.md`

## Global Constraints

- Base branch `development`; work on `feat/reminders-status`. Commit messages plain English, no attribution lines.
- Tax deadline ids stay exactly as `TaxCalendarService` builds them (`${slug(name)}-${YYYY}-${MM}-${statutoryDD}`); never change the id format. Windows and matching use `deadline.date`, never the id month.
- Scope: `organization:<organizationId>` when `user.organizationId` is set and `orgMembershipStatus = 'active'`, else `user:<userId>`. Tax and wFirma-term statuses, opt-outs and hints use the scope; custom reminders and their statuses are always the user scope.
- Opt-out groups (slug → group): `vat-7→vat-7`, `vat-ue→vat-ue`, `zus→zus`, `pit-4→pit-4`, `pit-4r→pit-4`, `pit-8ar→pit-8ar`, `pit-11→pit-11`, `cit→cit`, `cit-8→cit`.
- Tax period: monthly rules → previous month of the deadline's rule month; annual rules → previous year.
- Only the AI Budget company mirror (`AiBudgetExpense` of accounts returned by `getCompanyAccount`) is read; nothing private, nothing logged beyond ids/counts. Evidence stored: `{ accountId, externalId, amount, currency, date, text }` with `text` = merchant + description truncated to 140 chars.
- Never auto-`paid` on ambiguous evidence (tax-office transfer without a form symbol → `suggested`). A period code that disagrees blocks the match. A manual `done` is never overwritten by the matcher. An expense id the user rejected for an item is never re-applied to that item.
- Status row semantics: `status ∈ done | paid | suggested | open`; "not done" = no row, except a row with `status='open'` kept only to remember `dismissedExpenseIds`. (Refines the spec's `dismissed` value; same behaviour.)
- Overdue open items listed for 31 days after their date. List window default: 31 days back → 45 days ahead.
- Custom reminder: `title` 1–120 chars, `note` ≤ 500, `repeat ∈ none | monthly`; monthly on a day the month lacks → last day of month; no holiday shifting.
- All new user-facing strings in en/pl/ru. Mobile rows fit 390 px wide without horizontal overflow.
- `GET /api/tax-calendar/upcoming` keeps its current behaviour.

## Review Focus

1. A deadline shifted across a month boundary (CIT-8 31 Mar 2029 is a Saturday → 2 Apr): list key, period and matching window must still work — test in Task 1/3.
2. Two deadlines on the same day paid by one VAT micro-account transfer whose title names only `VAT-7`: only VAT-7 is marked, VAT-UE stays open — test in Task 3.
3. A user un-marks an auto-`paid` item, the next sync runs with the same expense: the item stays open — test in Task 5.
4. An organization where two members both have AI Budget connected and the same company account mirrored twice: one expense counted once — test in Task 5.
5. wFirma unreachable / not connected while listing: tax and custom items still returned, terms omitted, no 500 — test in Task 4.

---

### Task 1: Calendar helpers (rule key, group, period)

**Files:**
- Modify: `packages/api/src/services/tax-calendar.service.ts`, `packages/api/src/types/tax-calendar.types.ts`
- Test: `packages/api/src/services/__tests__/tax-calendar.service.test.ts`

**Interfaces:**
- Produces:
  - `TaxDeadline` gains `ruleKey: string` (slug part of the id, e.g. `pit-8ar`) and `ruleMonth: number` (the loop month used in the id).
  - `export type TaxPeriod = { kind: 'month'; year: number; month: number } | { kind: 'year'; year: number }`
  - `export function ruleGroupOf(ruleKey: string): string` (Global Constraints table; unknown → itself)
  - `export function taxPeriodOf(d: Pick<TaxDeadline, 'frequency' | 'ruleMonth'> & { id: string }): TaxPeriod` (year read from the id)
  - `export const RULE_GROUPS: readonly string[]` (the 7 group keys, display order)

- [ ] **Step 1: Write failing tests**
  - `vat-7-2026-12-25` → `ruleKey 'vat-7'`, `taxPeriodOf` → `{month, 2026, 11}`; `zus-2026-01-15` → `{month, 2025, 12}`; `cit-8-2029-03-31` → `{year, 2028}` and its `date` is 2029-04-02 while id stays `cit-8-2029-03-31`.
  - `ruleGroupOf('cit-8') === 'cit'`, `ruleGroupOf('pit-4r') === 'pit-4'`, `ruleGroupOf('vat-ue') === 'vat-ue'`.
- [ ] **Step 2:** `npx jest src/services/__tests__/tax-calendar.service.test.ts` → FAIL.
- [ ] **Step 3:** Implement; build `ruleKey` with the same slug expression already used for the id.
- [ ] **Step 4:** Tests PASS; also `npx jest src/services/__tests__/dashboard.service.test.ts src/services/notifications` still PASS.
- [ ] **Step 5:** Commit `feat(api): expose tax deadline rule key, group and tax period`.

### Task 2: Prisma models and migration

**Files:**
- Modify: `packages/api/prisma/schema.prisma`
- Create: `packages/api/prisma/migrations/20261211000000_add_reminders/migration.sql` (generated)

**Interfaces:**
- Produces (Prisma, table names in `@@map`):
  - `enum ReminderScopeType { user organization }`, `enum ReminderStatusValue { done paid suggested open }`, `enum ReminderStatusSource { manual ai_budget }`, `enum ReminderRepeat { none monthly }`
  - `ReminderStatus` (`reminder_statuses`): `id uuid`, `scopeType`, `scopeId uuid`, `itemKey String`, `status ReminderStatusValue`, `source ReminderStatusSource`, `evidence Json?`, `dismissedExpenseIds String[] @default([])`, `setByUserId uuid?`, `createdAt`, `updatedAt`; `@@unique([scopeType, scopeId, itemKey])`, `@@index([scopeType, scopeId])`.
  - `ReminderRuleOptOut` (`reminder_rule_opt_outs`): `id`, `scopeType`, `scopeId`, `ruleGroup String`, `setByUserId uuid`, `createdAt`; `@@unique([scopeType, scopeId, ruleGroup])`.
  - `ReminderHint` (`reminder_hints`): `id`, `scopeType`, `scopeId`, `hintKey String`, `dismissedAt DateTime @default(now())`; `@@unique([scopeType, scopeId, hintKey])`.
  - `CustomReminder` (`custom_reminders`): `id`, `userId uuid` (relation to User, cascade), `title String @db.VarChar(120)`, `note String? @db.VarChar(500)`, `date DateTime @db.Date`, `repeat ReminderRepeat @default(none)`, `deletedAt DateTime?`, `createdAt`, `updatedAt`; `@@index([userId, deletedAt])`.

- [ ] **Step 1:** Edit schema; run `npx prisma migrate dev --name add_reminders --create-only` against the local DB (docker `accounting-db`, port 5436) and inspect SQL (only CREATE TYPE/TABLE/INDEX, no drops).
- [ ] **Step 2:** `npx prisma migrate deploy && npx prisma generate`; `npx tsc --noEmit -p packages/api` passes.
- [ ] **Step 3:** Commit `feat(db): add reminder status, opt-out, hint and custom reminder tables`.

### Task 3: Pure payment matcher

**Files:**
- Create: `packages/api/src/services/reminders/payment-matcher.ts`
- Test: `packages/api/src/services/reminders/__tests__/payment-matcher.test.ts`

**Interfaces:**
- Consumes: `TaxPeriod`, `ruleGroupOf` (Task 1).
- Produces:
  - `export interface MatchableDeadline { key: string; ruleKey: string; date: Date; period: TaxPeriod }`
  - `export interface MatchableExpense { accountId: string; externalId: string; amount: string; currency: string; date: Date; text: string }`
  - `export interface PaymentMatch { key: string; status: 'paid' | 'suggested'; expense: MatchableExpense }`
  - `export function parseOkrPeriod(text: string): TaxPeriod | null` — `/OKR/` followed by `YY` + `M` + `MM` → month, `YY` + `R` → year (2000 + YY).
  - `export function matchTaxPayments(deadlines: MatchableDeadline[], expenses: MatchableExpense[], blocked: Map<string, Set<string>>): PaymentMatch[]` — `blocked` maps item key → rejected `externalId`s.
- Rules (case-insensitive, on `text`), window = expense date in [deadline.date − 35 d, deadline.date + 30 d]:
  - Symbols by group: `vat-7` `/\b(VAT-?7|JPK[_ ]?V7[MK]?|V7M)\b/`, `vat-ue` `/\bVAT-?UE\b/`, `pit-4` `/\bPIT-?4R?\b/`, `pit-8ar` `/\bPIT-?8AR\b/`, `cit` `/\bCIT(-?8)?\b/`, `pit-11` never matched (information return, no payment), `zus` handled by the ZUS rule.
  - Rule 1: symbol of the deadline's group present; if `parseOkrPeriod` returns a period it must equal `deadline.period` else no match → `paid`.
  - Rule 2: `zus` deadline and text matches `/\bZUS\b|Zak[łl]ad Ubezpiecze[ńn] Spo[łl]ecznych|\bDRA\b/` → `paid`.
  - Rule 3: text matches `/Urz[ąa]d Skarbowy|mikrorachunek|\bUS\b/` with no symbol of any group → `suggested` for the open non-ZUS deadline nearest in date.
  - Each expense used at most once (first by rule strength, then nearest date). Blocked pairs skipped.

- [ ] **Step 1: Failing tests** (fixtures inline): VAT-7 with `/OKR/26M11/SFP/VAT-7/` paid for `vat-7-2026-12-25`; same title with `/OKR/26M10/` → no match; VAT-7-only title on a day with VAT-UE → only VAT-7 (Review Focus 2); ZUS transfer → zus paid; "Przelew do Urząd Skarbowy" → suggested for nearest; expense outside window → none; blocked pair → none; one expense never yields two matches; `parseOkrPeriod('…/OKR/25R/…')` → `{year, 2025}`; CIT-8 shifted to 2029-04-02 matches a CIT-8 payment dated 2029-04-01 with `/OKR/28R/` (Review Focus 1).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(api): pure tax payment matcher for reminder auto-status`.

### Task 4: RemindersService (scope, merged list, mutations)

**Files:**
- Create: `packages/api/src/services/reminders/reminders.service.ts`, `reminders.types.ts`, `reminders.instance.ts`, `custom-occurrences.ts`
- Test: `packages/api/src/services/reminders/__tests__/reminders.service.test.ts`, `custom-occurrences.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers, Task 2 models, `taxCalendarService` (`getDeadlines`), `wfirmaServiceFactory` (`hasUserCredentials`, `getServiceForUser(...).findTerms({dateFrom,dateTo,limit:100})`, `.getCompanyData().vatPayer`).
- Produces (`reminders.types.ts`):
  - `type ReminderScope = { type: 'user' | 'organization'; id: string }`
  - `type ReminderItemStatus = 'open' | 'done' | 'paid' | 'suggested'`
  - `interface PaymentEvidence { accountId: string; externalId: string; amount: string; currency: string; date: string; text: string }`
  - `interface ReminderItem { key: string; kind: 'tax' | 'custom' | 'wfirma_term'; ruleGroup?: string; title: string; description?: string; date: string /* YYYY-MM-DD */; daysUntil: number; urgency: 'overdue' | 'urgent' | 'soon' | 'normal'; status: ReminderItemStatus; statusSource?: 'manual' | 'ai_budget'; evidence?: PaymentEvidence; canOptOut: boolean; customId?: string; repeat?: 'none' | 'monthly' }`
  - `interface RemindersList { items: ReminderItem[]; hidden: { ruleGroup: string; label: string }[]; hints: { key: 'not-vat-payer' }[] }`
- `custom-occurrences.ts`: `export function expandOccurrences(r: { id: string; date: Date; repeat: 'none' | 'monthly' }, from: Date, to: Date): Date[]` (monthly clamps to month end).
- `RemindersService` methods:
  - `resolveScope(userId: string): Promise<ReminderScope>`
  - `list(userId: string, opts: { locale: Locale; from?: Date; to?: Date; now?: Date }): Promise<RemindersList>` — keys: tax `deadline.id`, custom `custom:<id>:<YYYY-MM-DD>`, term `wfirma-term:<termId>:<YYYY-MM-DD>`; opted-out groups excluded and listed in `hidden`; urgency thresholds as in `tax-calendar.routes.ts` (≤3 urgent, ≤7 soon); items sorted open-first by date, then done/paid. wFirma failures are caught and logged → terms and hint omitted (Review Focus 5). Hint `not-vat-payer` when `vatPayer === false`, `vat-7` not opted out, and no `ReminderHint` row.
  - `setStatus(userId, key, status: 'done' | 'open'): Promise<void>` — `done` upserts `{status:'done', source:'manual'}`; `open` on a manual row deletes it; `open` on an `ai_budget` row with evidence sets `status:'open'` and appends evidence `externalId` to `dismissedExpenseIds`. Custom keys use user scope and must belong to the user (else `NotFoundError`).
  - `confirmSuggestion(userId, key)`: `suggested` → `paid` (keeps evidence, source `ai_budget`). `rejectSuggestion(userId, key)`: → `open` + dismissed id.
  - `setOptOut(userId, ruleGroup, optedOut: boolean)`; `dismissHint(userId, hintKey)`.
  - `createCustom(userId, input: { title: string; note?: string; date: string; repeat?: 'none' | 'monthly' })`, `updateCustom(userId, id, patch)`, `deleteCustom(userId, id)` (soft delete; only own rows).
  - `dueForNotification(userId, targetDate: Date, locale: Locale): Promise<ReminderItem[]>` — `list` filtered to `status === 'open' || status === 'suggested'` and `date === targetDate`, kinds `tax` and `custom`.

- [ ] **Step 1: Failing tests** with a mocked Prisma client (pattern of existing service tests): scope resolution (active org / pending org / none); list merges and keys; opt-out hides CIT and CIT-8; `setStatus` transitions incl. un-mark of auto paid; another user's custom id rejected; wFirma throwing still returns tax + custom; hint appears only for `vatPayer=false`; `expandOccurrences` Jan 31 monthly → Feb 28/29.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `feat(api): reminders service with statuses, opt-outs and custom reminders`.

### Task 5: Apply matches (sync hook + daily)

**Files:**
- Create: `packages/api/src/services/reminders/reminder-payment-sync.ts`
- Modify: `packages/api/src/services/ai-budget/ai-budget-sync.job.ts` (optional `afterCompanySync?: (userId: string) => Promise<void>` dep, called after each successful `syncCompany`, errors logged and swallowed), `packages/api/src/index.ts` (wire it), `packages/api/src/services/notifications/tax-deadline-reminder.service.ts` (call `runForAllConnected()` before the daily send)
- Test: `packages/api/src/services/reminders/__tests__/reminder-payment-sync.test.ts`, existing `ai-budget` job test

**Interfaces:**
- Consumes: `matchTaxPayments` (Task 3), `RemindersService.resolveScope` (Task 4), AI Budget `accounts.getCompanyAccount(userId)` and `repo.listMirrorExpenses(accountId, from, to)`.
- Produces: `class ReminderPaymentSync { runForUser(userId: string, now?: Date): Promise<{ paid: number; suggested: number }>; runForAllConnected(now?: Date): Promise<void> }`
  - Org scope: mirrors of all active members' company accounts, de-duplicated by `(accountId, externalId)` (Review Focus 4).
  - Deadlines: tax deadlines with date in [now − 60 d, now + 30 d], not opted out.
  - Writes: no row → create `paid`/`suggested` with evidence; existing `suggested` + new `paid` → upgrade; `done`/`paid`/`open` rows untouched except `open` rows feed `blocked` (Review Focus 3).

- [ ] **Step 1: Failing tests:** writes paid; does not touch manual done; respects dismissed ids; org de-dup; job calls hook only after success and survives hook throwing.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(api): mark reminders paid from AI Budget company payments`.

### Task 6: REST routes

**Files:**
- Create: `packages/api/src/routes/reminders.routes.ts`
- Modify: `packages/api/src/index.ts` (`app.use('/api/reminders', remindersRoutes)`)
- Test: `packages/api/src/routes/__tests__/reminders.routes.test.ts` (follow `push.routes.test.ts`)

**Interfaces:**
- Consumes: `remindersService` (Task 4).
- Produces (all `authenticate`, Zod, `{ success, data }` envelope; `NotFoundError` → 404, Zod → 400):
  - `GET /api/reminders?locale=pl|en|ru&from=YYYY-MM-DD&to=YYYY-MM-DD` → `RemindersList`
  - `PUT /api/reminders/items/:key/status` `{ status: 'done' | 'open' }`
  - `POST /api/reminders/items/:key/suggestion` `{ action: 'confirm' | 'reject' }`
  - `PUT /api/reminders/rules/:ruleGroup/opt-out` `{ optedOut: boolean }` (`ruleGroup` must be in `RULE_GROUPS`)
  - `POST /api/reminders/hints/:hintKey/dismiss`
  - `POST /api/reminders/custom`, `PATCH /api/reminders/custom/:id`, `DELETE /api/reminders/custom/:id`
- `:key` is URL-encoded by the client (contains `:`).

- [ ] Steps: failing tests (401 without token, 400 bad body, happy paths call the service with `req.user.id`) → implement → PASS → commit `feat(api): reminders REST routes`.

### Task 7: Notifications use the per-scope list

**Files:**
- Modify: `packages/api/src/services/notifications/tax-deadline-reminder.service.ts`
- Test: `packages/api/src/services/notifications/__tests__/tax-deadline-reminder.service.test.ts`

**Interfaces:**
- Consumes: `RemindersService.dueForNotification(userId, targetDate, locale)` (inject via constructor, default `remindersService`).
- Replace `matchingDeadlines(now, leadDays, locale)` with a per-user call; message lines use `item.title`. Telegram and push formats otherwise unchanged; day-level dedupe unchanged.

- [ ] Steps: failing tests (done item not sent; opted-out group not sent; custom reminder sent; colleague's done in org scope suppresses) → implement → existing tests updated and PASS → commit `feat(api): reminders notifications skip done and hidden items, include custom`.

### Task 8: AI chat tools

**Files:**
- Create: `packages/api/src/services/ai-chat/tools/reminder.tools.ts`, `packages/api/src/services/ai-chat/formatters/reminder.formatter.ts`
- Modify: `packages/api/src/services/ai-chat/tools/index.ts` (register next to `createGetTaxDeadlinesTool`, always available), `tax-calendar.tools.ts` and `term.tools.ts` descriptions
- Test: `packages/api/src/services/ai-chat/tools/__tests__/reminder.tools.test.ts`

**Interfaces:**
- Consumes: `remindersService` (Task 4). Keep the `(tool as any)(...)` pattern (typing OOM otherwise).
- Produces tools: `get_reminders({ daysAhead?: 1..90 })`, `set_reminder_status({ key, status: 'done'|'open' })`, `add_reminder({ title, date, repeat?, note? })`, `set_reminder_applicable({ ruleGroup, applicable: boolean })`. Formatter renders a localized markdown list with status marks (✅ done, 💳 paid, ❓ suggested, ⏳ open), keys in backticks so follow-up calls can use them.
- Descriptions: `get_reminders` is the tool for "what reminders/deadlines do I have"; `get_tax_deadlines` drops its "also call get_terms" note and says to prefer `get_reminders` for the user's list; `add_term` says to use it only when the user explicitly wants the wFirma terminarz, otherwise `add_reminder`.

- [ ] Steps: failing tests (each tool calls the service with `userId`, formats pl/ru/en, invalid ruleGroup rejected by schema) → implement → PASS → commit `feat(api): AI tools to list, add and mark reminders`.

### Task 9: Web data layer

**Files:**
- Create: `packages/web/src/types/reminders.types.ts`, `packages/web/src/lib/api/reminders.ts`, `packages/web/src/hooks/useReminders.ts`
- Modify: `packages/web/src/lib/api/endpoints.ts` (`REMINDERS` group)
- Test: `packages/web/src/hooks/__tests__/useReminders.test.tsx`

**Interfaces:**
- Produces: web mirrors of `ReminderItem`, `RemindersList`; `useReminders(locale)` → `{ data: RemindersList | undefined; isLoading; setStatus(key, status); confirmSuggestion(key); rejectSuggestion(key); setOptOut(ruleGroup, optedOut); dismissHint(key); addCustom(input); updateCustom(id, patch); deleteCustom(id) }`. Query key `['reminders', locale]`; mutations optimistic for `setStatus` (rollback on error) and invalidate `['reminders']` + `['tax-deadlines-upcoming']` on settle. Uses `apiClient`.

- [ ] Steps: failing tests (optimistic toggle + rollback; key URL-encoded) → implement → PASS → commit `feat(web): reminders API client and hook`.

### Task 10: Web reminder list UI (sidebar + dashboard)

**Files:**
- Create: `packages/web/src/components/reminders/ReminderList.tsx`, `ReminderRow.tsx`, `AddReminderForm.tsx`
- Modify: `packages/web/src/components/chat/ChatContainer.tsx` (replace `TaxDeadlineNudges` with `ReminderList compact`), `packages/web/src/app/dashboard/page.tsx` (use `ReminderList` instead of `TaxDeadlines`), `packages/web/src/i18n/locales/{en,pl,ru}.json` (`reminders` namespace)
- Test: `packages/web/src/components/reminders/__tests__/ReminderList.test.tsx`

**Interfaces:**
- Consumes: `useReminders` (Task 9).
- `ReminderList` props: `{ locale: string; compact?: boolean; onAsk?: (prompt: string) => void }`. Compact: up to 5 open items + "Done (n)" collapsed + "+ Reminder". Row: checkbox (done/undo), title (click → `onAsk` with the existing `taxDeadlineNudges.promptTemplate`), days label with urgency colour (reuse current classes), badge for `paid` (tap shows evidence date/amount/text), suggestion line with Confirm / Not this, "⋯" menu: "Not applicable to me" (tax only, confirmation text "Hides all future <group>"), Edit/Delete (custom only). Hidden groups line with "Show" per group. One-time VAT hint banner with Hide VAT / Keep.
- Every action button has an accessible label; nothing overflows at 390 px.

- [ ] **Step 1: Failing tests:** renders statuses; checkbox calls `setStatus`; opt-out menu only for tax; suggestion buttons; add form validates title/date; compact shows ≤5 open.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npx tsc --noEmit -p packages/web` shows no new errors (pre-existing ones in `tests/e2e/i18n/language-switch.spec.ts` are known).
- [ ] **Step 5:** Visual check: production build locally, Playwright at 390×844 and 1280×800 with mocked `/api/reminders`; assert `document.documentElement.scrollWidth === 390` and screenshot both.
- [ ] **Step 6:** Commit `feat(web): actionable reminders list in chat sidebar and dashboard`.

### Task 11: Docs

**Files:**
- Modify: `docs/wiki/tax-reminders.md`, `CLAUDE.md` (Key Services: `RemindersService`, `ReminderPaymentSync`; Key Patterns: status layer + "never auto-paid on ambiguous evidence")

- [ ] Steps: update → commit `docs: reminders statuses and auto-paid`.
