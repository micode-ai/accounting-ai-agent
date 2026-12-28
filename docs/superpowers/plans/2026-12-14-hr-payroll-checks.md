# HR Payroll Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Six payroll checks (reconciliation, missing month, unknown person, gross jump, not paid by the 10th, re-import changed amounts) shown to HR admins in `/hr`, in chat, and, for the urgent ones, once via Telegram and Web Push.

**Architecture:** A pure detector (`services/hr/checks/detector.ts`, no I/O, no clock) turns a snapshot into items with stable keys. `HrChecksService` loads the snapshot in the admin's `/hr` scope, drops dismissed items, and stores dismissals, mutes and notification marks in `HrCheckState`. The wFirma import records re-import diffs and covered periods on `HrImport` at write time. A notifier runs inside the existing daily reminder run.

**Tech Stack:** Express + Prisma + Jest (api), Next.js 15 + React Query + Jest/RTL (web), LangChain tool (chat).

**Spec:** `docs/superpowers/specs/2026-12-14-hr-payroll-checks-design.md`

## Global Constraints

- Admins only: `access.organizationId === null || access.isOrgAdmin`. Everyone else gets 403 `hr_admin_only` (`HrAdminOnlyError`). Members never see or get checks.
- Scope = `access.historyWhere` (org admin: organization records incl. deleted cards, never their personal ones; JDG: personal records).
- Constants, not settings: reconciliation tolerance **1 zł** (flag when `|a − b| > 1`), gross jump **> 20%**, payout deadline **the 10th of M+1** (items from the 11th, local time).
- Period = month worked (`YYYY-MM`). Checks 1, 2, 4 use the month total per contract; check 5 is per payroll row.
- No amounts, PESEL or names in logs. Telegram/push text: first name + last-name initial and month only, no amounts. Chat tool output: no amounts (chats are shared with org members).
- A dismissed key never comes back. A new re-import change has a new key (import id in the key).
- Telegram only when `TelegramLink.reminderEnabled`; push only when `User.pushRemindersEnabled` and a subscription exists.
- CRLF files: keep line endings. Never stage the stray untracked files (`Group 45.svg`, `bash.exe.stackdump`, `docs/KSEF_GUIDE_RU.md`, `docs/marketing/`, `packages/api/scripts/verify-receipt-sql.ts`); stage named paths only. `git checkout -- packages/web/tsconfig.tsbuildinfo` before commits. No attribution trailer lines in commit messages.
- Test data fictional (names like "Anna Testowa", amounts like 5000).

## Item keys (fixed here; every task uses them)

| type | severity | key |
|---|---|---|
| `reconciliation` | normal | `reconciliation:<employeeId>:<contractId>:<YYYY-MM>` |
| `missing_month` | normal | `missing_month:<employeeId>:<contractId>:<YYYY-MM>` |
| `unknown_person` | normal | `unknown_person:<importId>` |
| `gross_jump` | normal | `gross_jump:<employeeId>:<contractId>:<YYYY-MM>` |
| `unpaid` | urgent | `unpaid:<payrollRecordId>` |
| `unpaid_stale` | normal | `unpaid_stale:<YYYY-MM>` |
| `reimport_changed` | urgent | `reimport_changed:<importId>:<payrollRecordId>` |
| reconciliation mute (state row only) | — | `mute:reconciliation:<employeeId>` |

Ruling: check 5 keys use the payroll record id instead of the list number. The record is unique per list, and wFirma list numbers contain `/`, which breaks a URL path segment.

Key format regex (routes): `/^[a-z_]+(?::(?:[0-9a-f-]{36}|\d{4}-\d{2}))+$/`.

## Review Focus

1. An org admin who also has personal (JDG) records: checks show only organization records, and personal records never leak into the org list or the reverse. Test: Task 5 `scopes org admin to organization records only`.
2. A former (deleted) employee: no `missing_month` after deletion, but their unpaid and re-import items still show. Test: Task 1 `deleted employee gets no missing month`, Task 3 `deleted employee unpaid row still flagged`.
3. Year boundary: the January deadline of a December period is 2027-01-11, the gross jump compares 2027-01 with 2026-12, and January YTD is complete by definition. Test: Task 1 `december deadline is january 11 next year`, Task 2 `january has complete ytd`.
4. A re-import that only marks a row paid, or changes nothing, creates no `reimport_changed`. Test: Task 4 `paid-only update records no change`.
5. A member, or an admin with reminders off, gets no HR notification, and one with no channel does not consume `notifiedAt`. Test: Task 7 `member is never notified`, `no channel leaves item unnotified`.

---

### Task 1: Detector core: types, dates, checks 2, 3, 4

**Files:**
- Create: `packages/api/src/services/hr/checks/types.ts`, `packages/api/src/services/hr/checks/periods.ts`, `packages/api/src/services/hr/checks/detector.ts`
- Test: `packages/api/src/services/hr/checks/__tests__/detector.test.ts`, `packages/api/src/services/hr/checks/__tests__/test-snapshot.ts` (fixture builder)

**Interfaces:**
- Produces (`types.ts`):
```ts
export type HrCheckType = 'reconciliation' | 'missing_month' | 'unknown_person' | 'gross_jump' | 'unpaid' | 'unpaid_stale' | 'reimport_changed';
export type HrCheckSeverity = 'urgent' | 'normal';
export type CheckField = 'gross' | 'net' | 'tax' | 'zusEmployee' | 'zusEmployer';
export interface HrCheckItem {
  key: string; type: HrCheckType; severity: HrCheckSeverity;
  employeeId: string | null; employeeName: string | null; contractId: string | null;
  period: string | null; importId: string | null; payrollRecordId: string | null;
  mismatches?: { field: CheckField; wfirma: number; ours: number }[];   // reconciliation
  changes?: { field: CheckField; before: number | null; after: number | null }[]; // reimport_changed
  grossPrev?: number; grossNow?: number;                                // gross_jump
  list?: string; asOf?: string | null; rows?: number; held?: number;    // unpaid / unpaid_stale / unknown_person
}
export interface PayrollChange { payrollRecordId: string; employeeId: string; period: string; before: Partial<Record<CheckField, number | null>>; after: Partial<Record<CheckField, number | null>>; }
export interface CheckSnapshot {
  today: Date;
  employees: { id: string; firstName: string; lastName: string; deleted: boolean }[];
  contracts: { id: string; employeeId: string; type: PaymentType; status: ContractStatus; startDate: Date; endDate: Date | null; costDeductionRate: number | null; pit2Filed: boolean; updatedAt: Date }[];
  payrolls: { id: string; employeeId: string; contractId: string; period: string; source: 'calculated' | 'wfirma'; externalList: string; grossAmount: number; bonuses: number; netAmount: number; incomeTax: number | null; zusEmployeeTotal: number | null; zusEmployerTotal: number | null; taxBase: number | null; paidAt: Date | null; createdAt: Date }[];
  absences: { employeeId: string; type: AbsenceType; startDate: Date; endDate: Date }[];
  imports: { id: string; kind: 'employees' | 'contracts' | 'payroll'; status: 'applied' | 'needs_confirmation'; createdAt: Date; periods: string[]; held: number; changes: PayrollChange[] }[];
  mutedEmployeeIds: string[];
}
```
- Produces (`periods.ts`): `payoutDeadline(period: string): Date` (local midnight of the 11th of M+1: items exist when `today >= payoutDeadline`), `prevPeriod(p: string): string`, `periodOf(d: Date): string`, `monthsBetween(from: string, to: string): string[]` (inclusive, ascending), `overlapsMonth(start: Date, end: Date | null, period: string): boolean`.
- Produces (`detector.ts`): `detectChecks(s: CheckSnapshot): HrCheckItem[]`, sorted urgent first, then period descending, then employee name. Tasks 2 and 3 add their checks to this function. `employeeName` = `"First Last"`.

- [ ] **Step 1: Write the failing tests** (fixture builder `snap(partial)` fills empty arrays and `today`):
  - `december deadline is january 11 next year`: `payoutDeadline('2026-12')` equals `new Date(2027, 0, 11)`; `prevPeriod('2027-01') === '2026-12'`.
  - `missing month raised from the 11th`: an active employment contract from 2026-01-01, rows for 2026-01..2026-10, no row for 2026-11. With `today = 2026-12-10` there is no `missing_month`; with `today = 2026-12-11` there is one with key `missing_month:e1:c1:2026-11`, severity `normal`.
  - `missing month never before the first payroll row of the scope`: contract from 2025-03, the first row in the scope is 2026-06: no item for 2025-03..2026-05.
  - `missing month only for active monthly types`: `work_contract`, `dividend`, `terminated` and `draft` contracts give no item; `mandate_contract` and `board_resolution` do.
  - `missing month stops at contract end`: endDate 2026-09-15 gives no item for 2026-10.
  - `deleted employee gets no missing month`.
  - `unknown person per held import`: an import with `status: 'needs_confirmation'`, `held: 2` gives `unknown_person:<importId>` with `held: 2`; an applied import gives nothing.
  - `gross jump over 20 percent`: same contract, 2026-10 gross 5000, 2026-11 gross 6100 (bonuses 0) gives `gross_jump:e1:c1:2026-11` with `grossPrev: 5000, grossNow: 6100`; 6000 (exactly 20%) gives nothing.
  - `gross jump ignores bonuses`: 2026-11 gross 7000 with bonuses 2000 gives nothing.
  - `gross jump sums several lists`: 2026-11 rows 3000 + 3100 compare as 6100.
  - `gross jump skipped`: (a) contract `updatedAt` after the 2026-10 row's `createdAt`; (b) a `sick_leave` absence overlapping 2026-10 or 2026-11; (c) the contract started in 2026-10; (d) the contract ends in 2026-11. Each gives nothing.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/checks --silent`
Expected: FAIL, cannot find module `../detector`.

- [ ] **Step 3: Implement `types.ts`, `periods.ts`, and `detectChecks` with checks 2, 3, 4.** Missing month: for each active monthly contract of a non-deleted employee, check months from `max(periodOf(startDate), first payroll period in the snapshot)` to the latest period whose deadline has passed, capped at `periodOf(endDate)`. A month counts as present if any row exists for (employee, contract, period).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd packages/api && npx jest src/services/hr/checks --silent`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/hr/checks
git commit -m "feat(hr): payroll checks detector - missing month, unknown person, gross jump"
```

### Task 2: Reconciliation (check 1)

**Files:**
- Modify: `packages/api/src/services/hr/payroll-calculator.ts` (add `calculateForContract`), `packages/api/src/services/hr/payroll.service.ts:70-92` (use it)
- Create: `packages/api/src/services/hr/checks/reconcile.ts`
- Modify: `packages/api/src/services/hr/checks/detector.ts`
- Test: `packages/api/src/services/hr/checks/__tests__/reconcile.test.ts`, add cases to `detector.test.ts`

**Interfaces:**
- Consumes: `CheckSnapshot`, `HrCheckItem` (Task 1).
- Produces:
  - `calculateForContract(type: PaymentType, gross: number, config: TaxConfig, costRate: number, pit2: boolean, ytd: { income: number; taxBase: number }): PayrollCalculation` in `payroll-calculator.ts`. This is the switch currently inside `PayrollService.calculatePayroll`, moved out unchanged. `calculatePayroll` calls it, so existing tests guard the move.
  - `ytdFromRows(s: CheckSnapshot, employeeId: string, period: string): { income: number; taxBase: number }`: the same rules as `PayrollService.getYtd` (`payroll.service.ts:222`). Income = gross of earlier rows this year on employment/mandate contracts. Tax base = employment rows: `taxBase`, or for wFirma rows `gross − zusEmployeeTotal` when `taxBase` is null.
  - `ytdComplete(s: CheckSnapshot, employeeId: string, period: string): boolean`: every month from `max(YYYY-01, month of the employee's earliest contract start)` to M−1 has at least one row of that employee.
  - `reconcileItems(s: CheckSnapshot): HrCheckItem[]`, called from `detectChecks`.

- [ ] **Step 1: Write the failing tests.** Build expected values by calling `calculateForContract` in the test (no hard-coded tax tables):
  - `matching wfirma row gives no item`: an employment contract with a wFirma row whose tax, zusEmployee and net equal our calculation ±0.50.
  - `tax off by more than 1 zl is flagged`: wFirma tax = ours + 1.01 gives `reconciliation:e1:c1:2026-03` with `mismatches: [{ field: 'tax', wfirma, ours }]`; ours + 1.00 gives nothing.
  - `zus pracownika matches social or social plus health`: wFirma zusEmployee equal to our social total (emerytalne + rentowe + chorobowe) matches, and equal to `zusEmployee.total` matches too. Ruling: the export does not say which one "ZUS pracownika" holds; `getYtd` already treats it as social only, so either match counts.
  - `null fields are not compared`: tax null and ZUS null with net off by 50 flags only `net`.
  - `skips`: (a) a `sick_leave` or `maternity` absence overlapping the month; (b) `dividend` contract; (c) a row whose contract is missing from the snapshot; (d) 2026-02 missing for an employee whose contract started 2026-01, so 2026-03 gets no item; (e) the employee is in `mutedEmployeeIds`; (f) `source: 'calculated'` rows are never reconciled.
  - `january has complete ytd`: `ytdComplete(s, 'e1', '2027-01') === true` with no rows at all.
  - `ytd starts at first contract`: contract from 2026-05, rows 2026-05..2026-07: `ytdComplete(..., '2026-08')` is true.
  - `month total per contract`: two wFirma rows in 2026-03 (lists `1/3/2026`, `2/3/2026`) are reconciled as one sum.
  - `ytd uses earlier rows`: an employment row in 2026-02 changes the 2026-03 expected values exactly as `ytdFromRows` predicts (income and taxBase match a hand sum of the fixture).

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/checks src/services/hr/__tests__/payroll --silent`
Expected: the new reconcile tests FAIL (`calculateForContract` is not exported); the existing payroll tests pass.

- [ ] **Step 3: Implement.** Move the switch into `calculateForContract`. Cost rate = `costDeductionRate / 100`, or 0.20 when null; config = `getTaxConfig(year)`. Then write `reconcile.ts`: group wFirma rows by (employee, contract, period), sum gross/net/tax/zus (tax or ZUS is "null" if any row in the group is null), and compare. `ours.tax` = `incomeTax`, `ours.net` = `net`.

- [ ] **Step 4: Run to verify they pass**

Run: `cd packages/api && npx jest src/services/hr --silent`
Expected: PASS, including the existing `payroll.service` tests.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/hr/payroll-calculator.ts packages/api/src/services/hr/payroll.service.ts packages/api/src/services/hr/checks
git commit -m "feat(hr): reconciliation check against our calculation"
```

### Task 3: Not paid by the 10th (check 5) and re-import changes (check 6)

**Files:**
- Modify: `packages/api/src/services/hr/checks/detector.ts`
- Test: add to `packages/api/src/services/hr/checks/__tests__/detector.test.ts`

**Interfaces:**
- Consumes: `CheckSnapshot.imports[].periods/changes/createdAt`, `payoutDeadline` (Task 1).
- Produces: `unpaid`, `unpaid_stale`, `reimport_changed` items from `detectChecks`.

- [ ] **Step 1: Write the failing tests** (period 2026-11, deadline 2026-12-11):
  - `calculated unpaid row is urgent after the 10th`: `source: 'calculated'`, `paidAt: null`, today 2026-12-11 gives `unpaid:<rowId>` urgent with `list: ''`; today 2026-12-10 gives nothing; `paidAt` set gives nothing.
  - `wfirma unpaid with fresh import is urgent`: a payroll import with `periods: ['2026-11']` created 2026-12-12 and the row unpaid gives `unpaid:<rowId>` urgent with `list: '1/11/2026'`.
  - `wfirma unpaid with stale import gives one nudge per month`: the last import covering 2026-11 was created 2026-11-30, two unpaid rows give exactly one `unpaid_stale:2026-11`, normal, `rows: 2`, `asOf: '2026-11-30'`, and no `unpaid` items.
  - `stale with no import at all`: `asOf: null`.
  - `unpaid looks back 6 months only`: a row of 2026-04 (deadline 2026-05-11, more than 183 days before today 2026-12-11) gives nothing. Ruling: the spec is silent on old history; a year of imported history with stale `Pozostało` would flood the list and the first notification, so check 5 covers periods whose deadline is within the last 183 days. Cost if wrong: an unpaid salary older than 6 months is not flagged.
  - `deleted employee unpaid row still flagged`.
  - `reimport change is urgent with before and after`: an import with `changes: [{ payrollRecordId: 'p1', employeeId: 'e1', period: '2026-10', before: { gross: 5000 }, after: { gross: 5200 } }]` gives `reimport_changed:<importId>:p1` urgent with `changes: [{ field: 'gross', before: 5000, after: 5200 }]`.
  - `reimport change for a deleted payroll row is dropped`: `p1` is not in `payrolls`, so no item.
  - `sorting`: urgent items come before normal ones.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/checks --silent`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement** in `detectChecks`. "Fresh" = the latest `kind: 'payroll'` import whose `periods` include M has `createdAt >= payoutDeadline(M)`.

- [ ] **Step 4: Run to verify they pass**

Run: `cd packages/api && npx jest src/services/hr/checks --silent`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/hr/checks
git commit -m "feat(hr): unpaid-by-the-10th and re-import change checks"
```

### Task 4: Schema and migration; the import records changes and periods

**Files:**
- Modify: `packages/api/prisma/schema.prisma` (`HrImport` + new `HrCheckState`)
- Create: `packages/api/prisma/migrations/20261216100000_hr_payroll_checks/migration.sql`
- Modify: `packages/api/src/services/hr/wfirma-import/planner.ts`, `packages/api/src/services/hr/wfirma-import/hr-import.service.ts`
- Test: add to `packages/api/src/services/hr/wfirma-import/__tests__/planner.payroll.test.ts`, `hr-import.service.test.ts` and `hr-import.confirm.test.ts`

**Interfaces:**
- Consumes: `PayrollChange`, `CheckField` (Task 1).
- Produces:
  - Prisma: `HrImport.changes Json?` (array of `PayrollChange`), `HrImport.periods String[] @default([])`.
  - Prisma model:
```prisma
model HrCheckState {
  id          String            @id @default(uuid()) @db.Uuid
  scopeType   ReminderScopeType
  scopeId     String            @db.Uuid
  itemKey     String
  dismissedAt DateTime?
  dismissedBy String?           @db.Uuid
  notifiedAt  DateTime?
  createdAt   DateTime          @default(now())
  updatedAt   DateTime          @updatedAt

  @@unique([scopeType, scopeId, itemKey])
  @@index([scopeType, scopeId])
  @@map("hr_check_states")
}
```
  - `ImportPlan` gains `changes: Omit<PayrollChange, never>[]` and `periods: string[]`. Periods are those of payroll rows that matched an employee and contract (created, updated or unchanged), sorted and unique. Held and skipped rows are not covered.
  - `HrImportService.importFile` stores `changes` (or `Prisma.JsonNull` when empty) and `periods`. `confirm` appends the confirmation plan's changes and periods to the record's.

- [ ] **Step 1: Write the failing tests:**
  - `amount update records a change`: an existing wFirma row (gross 5000, net 3600, tax 300, zusEmployee 685.4) and a re-import with gross 5200, net 3700 gives `plan.changes = [{ payrollRecordId, employeeId, period, before: { gross: 5000, net: 3600 }, after: { gross: 5200, net: 3700 } }]`. Field mapping: `grossAmount→gross`, `netAmount→net`, `incomeTax→tax`, `zusEmployeeTotal→zusEmployee`, `zusEmployerTotal→zusEmployer`. Bonuses and employer cost changes alone record no change.
  - `paid-only update records no change`: the same amounts with `Pozostało` 0 sets `paidAt` and gives `plan.changes = []`; an identical re-import gives `[]`.
  - `periods covered`: rows for 2026-10 and 2026-11 plus one held row for 2026-12 give `plan.periods = ['2026-10', '2026-11']`.
  - Service: `importFile stores changes and periods`: `tx.hrImport.create` receives `changes` and `periods` (mocked Prisma, as the existing service tests do). `confirm appends periods`: the record has `periods: ['2026-10']`, the confirmation covers 2026-12, and the update data has `periods: ['2026-10', '2026-12']`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/wfirma-import --silent`
Expected: FAIL on the new cases.

- [ ] **Step 3: Edit the schema, write the migration SQL, and implement.** Migration: `ALTER TABLE "hr_imports" ADD COLUMN "changes" JSONB, ADD COLUMN "periods" TEXT[] DEFAULT ARRAY[]::TEXT[];`, plus `CREATE TABLE "hr_check_states"` with the unique index and the index above (reuse the existing `"ReminderScopeType"` enum).

- [ ] **Step 4: Verify the schema and migration agree, then run tests**

Run: `cd packages/api && npx prisma validate && npx prisma generate && npx tsc --noEmit -p . && npx jest src/services/hr --silent`
Expected: schema valid, client generated, tsc clean, tests PASS. If the `aia-shadow-pg` container is running, also run `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <shadow url>`. Expected: an empty diff.

- [ ] **Step 5: Commit**

```bash
git add packages/api/prisma/schema.prisma packages/api/prisma/migrations/20261216100000_hr_payroll_checks packages/api/src/services/hr/wfirma-import
git commit -m "feat(hr): record re-import changes and covered periods; HrCheckState table"
```

### Task 5: HrChecksService (snapshot, dismiss, mute) and REST

**Files:**
- Create: `packages/api/src/services/hr/checks/hr-checks.service.ts`
- Modify: `packages/api/src/services/hr/hr.service.ts` (facade: `readonly checks`, methods below), `packages/api/src/routes/hr.routes.ts`
- Test: `packages/api/src/services/hr/checks/__tests__/hr-checks.service.test.ts`, `packages/api/src/routes/__tests__/hr.routes.checks.test.ts` (follow `hr.routes.import.test.ts`)

**Interfaces:**
- Consumes: `detectChecks`, `CheckSnapshot`, `HrCheckItem` (Tasks 1-3), the `HrCheckState` and `HrImport` columns (Task 4).
- Produces:
```ts
export interface HrChecksResult { items: HrCheckItem[]; counts: { urgent: number; normal: number }; muted: { employeeId: string; name: string }[] }
export class HrChecksError extends Error { constructor(readonly code: 'hr_check_invalid_key' | 'hr_employee_not_found') }
export const CHECK_KEY_RE: RegExp; // the regex from the Item keys section
export function isChecksAdmin(access: HrAccess): boolean;
export class HrChecksService {
  constructor(prisma: PrismaClient, now?: () => Date);
  list(access: HrAccess): Promise<HrChecksResult>;            // items minus dismissed
  dismiss(access: HrAccess, key: string): Promise<void>;      // upsert dismissedAt=now, dismissedBy=userId
  undismiss(access: HrAccess, key: string): Promise<void>;    // dismissedAt=null (keeps notifiedAt)
  mute(access: HrAccess, employeeId: string): Promise<void>;  // upsert state row mute:reconciliation:<id>
  unmute(access: HrAccess, employeeId: string): Promise<void>;// delete that row
  pendingNotifications(access: HrAccess): Promise<HrCheckItem[]>; // not dismissed, notifiedAt null, and urgent or unpaid_stale
  markNotified(access: HrAccess, keys: string[]): Promise<void>;
}
```
  - The scope of state rows is `{ scopeType: 'organization', scopeId: orgId }` for an org admin and `{ scopeType: 'user', scopeId: userId }` for a JDG.
  - `HRService` facade: `listHrChecks(userId)`, `dismissHrCheck(userId, key)`, `undismissHrCheck(userId, key)`, `muteHrReconciliation(userId, employeeId)`, `unmuteHrReconciliation(userId, employeeId)`.
  - REST (all return `{ success: true, data }`): `GET /api/hr/checks` → `HrChecksResult`; `POST|DELETE /api/hr/checks/:key/dismiss`; `POST|DELETE /api/hr/checks/mute/:employeeId`. `hrAccessError` maps `HrChecksError`: `hr_check_invalid_key` → 400, `hr_employee_not_found` → 404. `:employeeId` is validated as a uuid (400).

- [ ] **Step 1: Write the failing tests** (mocked Prisma):
  - `member gets hr_admin_only`: all six methods reject with `HrAdminOnlyError` for a member access (`buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false })`).
  - `scopes org admin to organization records only`: `employee.findMany` is called with `where: access.historyWhere` (organization only); `hrImport.findMany` with `{ organizationId: 'o1' }`; state rows with `{ scopeType: 'organization', scopeId: 'o1' }`.
  - `jdg uses user scope`: personal access uses `{ scopeType: 'user', scopeId: 'u1' }` and imports `{ userId: 'u1', organizationId: null }`.
  - `dismissed items are hidden and counts follow`: a state row with `dismissedAt` for one of two detected keys gives one item, and `counts` match.
  - `mute rows feed the detector and list muted employees`: a `mute:reconciliation:e1` row gives `mutedEmployeeIds: ['e1']` in the snapshot and `muted: [{ employeeId: 'e1', name: 'Anna Testowa' }]`.
  - `invalid key is rejected`: `dismiss(access, 'unpaid:../x')` rejects with `hr_check_invalid_key`.
  - `mute unknown employee is 404`: an employee outside `historyWhere` rejects with `hr_employee_not_found`.
  - `pendingNotifications`: returns urgent and `unpaid_stale` items without `notifiedAt` and not dismissed; skips normal items of other types.
  - Routes: `GET /api/hr/checks` 200 with data; `POST /api/hr/checks/unpaid%3A<uuid>/dismiss` reaches `dismissHrCheck` with the decoded key; a member gets 403 `{ error: 'hr_admin_only' }`; a bad uuid in mute gives 400.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/checks src/routes/__tests__/hr.routes.checks --silent`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement.** The snapshot loader selects only the fields in `CheckSnapshot`, with no PESEL. Imports are payroll imports of the scope with `periods`, `changes` and `summary.held`. The loader runs `detectChecks` with `today = now()`. Logs carry `userId` and counts only.

- [ ] **Step 4: Run to verify they pass**

Run: `cd packages/api && npx jest src/services/hr src/routes --silent && npx tsc --noEmit -p .`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/hr/checks packages/api/src/services/hr/hr.service.ts packages/api/src/routes/hr.routes.ts packages/api/src/routes/__tests__/hr.routes.checks.test.ts
git commit -m "feat(hr): checks service and REST endpoints"
```

### Task 6: Text: API i18n, chat tool `list_hr_checks`, and notification text

**Files:**
- Modify: `packages/api/src/i18n/index.ts` (`HRTranslations.checks` type) and `packages/api/src/i18n/locales/{pl,en,ru}.json` (a `checks` block in the HR section `getHRTranslations` reads)
- Create: `packages/api/src/services/hr/checks/text.ts`, `packages/api/src/services/ai-chat/tools/hr-checks.tools.ts`
- Modify: `packages/api/src/services/ai-chat/tools/hr.tools.ts` (re-export), `packages/api/src/services/ai-chat/tools/index.ts` (register next to `createListHrImportsTool` in both lists and the HR block)
- Test: `packages/api/src/services/hr/checks/__tests__/text.test.ts`, `packages/api/src/services/ai-chat/__tests__/hr-checks-tools.test.ts`

**Interfaces:**
- Consumes: `HrChecksResult`, `HrCheckItem` (Task 5).
- Produces:
  - `formatChecksForChat(result: HrChecksResult, locale: Locale): string`: a markdown list of type label + employee name + month, with no amounts. When empty: the localized "no checks" line.
  - `formatChecksNotification(items: HrCheckItem[], locale: Locale): { title: string; body: string }`. Title: pl `Kadry: {n} do sprawdzenia`, en `HR: {n} checks need you`, ru `Кадры: {n} проверок требуют внимания`. Body lines: `• {label} — {First} {L}. ({month})`, or without the name for `unpaid_stale`. The link is added by the notifier.
  - `shortName(first: string, last: string): string` → `"Anna T."`.
  - `createListHrChecksTool(hrService: HRService, userId: string, locale: Locale): StructuredToolInterface`, name `list_hr_checks`, empty schema. Description: "List HR payroll checks that need the admin's attention (reconciliation with wFirma, missing month, unknown person, gross jump, unpaid after the 10th, re-imported changed amounts). Use when the user asks whether payroll is OK or what needs checking. Admin only." Errors go through `hrAccessErrorText`.

- [ ] **Step 1: Write the failing tests:**
  - `chat text has no amounts`: a result with a reconciliation item (`mismatches` 300 vs 301.5) and a gross jump (5000 → 6100) produces text containing the employee name and `2026-11`, and matching none of `/300|301|5000|6100/`.
  - `notification uses short names and no amounts`: the body contains `Anna T.`, not `Testowa`, and no digits other than the month.
  - `all types have labels in pl en ru`: for each `HrCheckType` and locale, the label is non-empty and differs from the raw type string.
  - Tool: `list_hr_checks returns text`; `a member gets the localized admin-only text` (mirrors `hr-import-tools.test.ts`).

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/checks/__tests__/text src/services/ai-chat/__tests__/hr-checks-tools --silent`
Expected: FAIL.

- [ ] **Step 3: Implement.** Also update any test or doc that counts registered tools if the suite has one: search with `grep -rn "list_hr_imports" packages/api/src` and the tool-count assertions.

- [ ] **Step 4: Run to verify they pass**

Run: `cd packages/api && npx jest src/services/hr src/services/ai-chat --silent && npx tsc --noEmit -p .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/i18n packages/api/src/services/hr/checks packages/api/src/services/ai-chat/tools/hr-checks.tools.ts packages/api/src/services/ai-chat/tools/hr.tools.ts packages/api/src/services/ai-chat/tools/index.ts packages/api/src/services/ai-chat/__tests__/hr-checks-tools.test.ts
git commit -m "feat(hr): list_hr_checks chat tool and localized check text"
```

### Task 7: Daily notifier

**Files:**
- Create: `packages/api/src/services/hr/checks/hr-checks-notifier.ts`
- Modify: `packages/api/src/services/notifications/tax-deadline-reminder.service.ts` (optional 5th constructor arg; `runDaily` calls it), `packages/api/src/services/notifications/tax-deadline-reminder.instance.ts`
- Test: `packages/api/src/services/hr/checks/__tests__/hr-checks-notifier.test.ts`, add a case to `packages/api/src/services/notifications/__tests__/tax-deadline-reminder.service.test.ts`

**Interfaces:**
- Consumes: `HrChecksService.pendingNotifications/markNotified` (Task 5), `formatChecksNotification` (Task 6), `resolveHrAccess`, `isChecksAdmin`.
- Produces:
```ts
export class HrChecksNotifier {
  constructor(deps: {
    prisma: PrismaClient;
    checks: Pick<HrChecksService, 'pendingNotifications' | 'markNotified'>;
    telegram: Pick<TelegramBotService, 'isInitialized' | 'sendProactiveMessage'>;
    push: Pick<PushNotificationService, 'isEnabled' | 'sendToUser'>;
  });
  runDaily(now: Date): Promise<void>;
}
```
  - Ruling: ride the existing daily run (`TaxDeadlineReminderService.runDaily`, once a day at `TAX_REMINDER_HOUR`, Redis-deduped) instead of a second scheduler. `runDaily` calls `hrChecksNotifier.runDaily(now)` in its own try/catch after the payment sync.
  - Candidates: users with `orgRole: 'admin'`, `orgMembershipStatus: 'active'`, `deletedAt: null` whose organization has an employee, plus `employee.userId` of records with `organizationId: null`. For each candidate: `resolveHrAccess`, keep it if `isChecksAdmin`, and group by scope (org id, or `user:<id>`). Compute pending items once per scope, then send to each admin of the scope. Telegram: their `TelegramLink` with `reminderEnabled`, text = title + body + `\n{FRONTEND_URL}/hr?tab=checks`. Push: `pushRemindersEnabled` with a subscription, `{ title, body, url: '/hr?tab=checks', tag: 'hr-checks-<YYYY-MM-DD>' }`. After at least one successful send in the scope, `markNotified(access, keys)`. Locale = the user's `locale` (default `pl`). Logs: scope count, item count, sent count.

- [ ] **Step 1: Write the failing tests** (fake deps):
  - `sends once per admin and marks notified`: one org with two admins (one with Telegram, one with push) and two pending items. Each admin gets one message, both channels are called once, and `markNotified` is called once with both keys.
  - `member is never notified`: a member of the org with Telegram linked gets nothing (only admins are candidates, and `isChecksAdmin` guards it too).
  - `reminders off means no message`: an admin with `reminderEnabled: false` and push disabled gets nothing, and `markNotified` is not called.
  - `no channel leaves item unnotified`: the same as above, asserting the items stay pending.
  - `no pending items sends nothing`.
  - `payload has no amounts`: the sent text contains no number other than the month and the date in the tag.
  - Tax reminder service: `runDaily calls the hr notifier and survives its error`: the notifier rejecting does not stop the push reminders.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/checks/__tests__/hr-checks-notifier src/services/notifications --silent`
Expected: FAIL.

- [ ] **Step 3: Implement and wire the instance** (`new HrChecksNotifier({ prisma, checks: hrService.checks, telegram: telegramBotService, push: pushNotificationService })` passed as the 5th argument).

- [ ] **Step 4: Run to verify they pass**

Run: `cd packages/api && npx jest src/services/hr src/services/notifications --silent && npx tsc --noEmit -p .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/hr/checks packages/api/src/services/notifications
git commit -m "feat(hr): daily Telegram and push notice for urgent payroll checks"
```

### Task 8: Web: Checks tab, badge, Payroll banner

**Files:**
- Modify: `packages/web/src/types/hr.types.ts`, `packages/web/src/lib/api/endpoints.ts` (`HR.CHECKS`, `HR.CHECK_DISMISS(key)`, `HR.CHECK_MUTE(employeeId)`), `packages/web/src/lib/api/hr.ts`, `packages/web/src/hooks/useHr.ts`, `packages/web/src/components/hr/HrSection.tsx`, `packages/web/src/components/hr/PayrollTab.tsx`, `packages/web/src/i18n/locales/{en,pl,ru}.json` (`hr.checks`, `hr.tabs.checks`)
- Create: `packages/web/src/components/hr/ChecksTab.tsx`
- Test: `packages/web/src/components/hr/__tests__/ChecksTab.test.tsx`, add cases to the existing `HrSection` and `PayrollTab` tests

**Interfaces:**
- Consumes: REST from Task 5 (raw `HrChecksResult` under `data`, unwrapped by apiClient).
- Produces:
  - Types `HrCheckItem`, `HrChecksResult` mirroring the API.
  - API: `fetchHrChecks(): Promise<HrChecksResult>`, `dismissHrCheck(key)`, `undismissHrCheck(key)`, `muteReconciliation(employeeId)`, `unmuteReconciliation(employeeId)`. Writes pass `W` (`{ retries: 0 }`); keys go through `encodeURIComponent`.
  - Hook `useHrChecks(enabled: boolean)` with query key `['hr', 'checks']`. Mutations `dismissCheck`, `undismissCheck`, `muteReconciliation`, `unmuteReconciliation` in `useHrMutations` (they invalidate `['hr']` like the rest).
  - `HrTabId` gains `'checks'`, placed right after `'payroll'` in `ADMIN_TABS`. The tab label shows the open count as a badge when it is above 0 (red when any item is urgent).
  - `PayrollTab`: the initial period reads `?period=YYYY-MM` when valid, otherwise the current month. A one-line banner reads "{n} checks for this month" when items with `period === selected` exist; its button calls `onNavigate('checks')`.
  - `ChecksTab`: one row per item with the employee, month, a plain-words reason, the figures (mismatches "wFirma X / ours Y", changes "X → Y", gross jump "X → Y", unpaid list, stale "as of {date}", held count), and a link. Links: `reconciliation`, `missing_month`, `gross_jump`, `unpaid`, `reimport_changed` → `?tab=payroll&period=<period>`; `unknown_person`, `unpaid_stale` → `?tab=import`. Buttons: "Checked, all fine" (dismiss); reconciliation items add "Don't reconcile this employee" (mute). The bottom lists muted employees, each with "Reconcile again" (unmute). Empty state: "Nothing to check". Errors use `errorText`.

- [ ] **Step 1: Write the failing tests** (mock `@/lib/api/hr` as the existing HR tests do):
  - `ChecksTab lists items with reason and figures`: a reconciliation item shows the name, `2026-11` and both figures; an unpaid item shows the list number.
  - `dismiss calls the api with the key`: clicking "Checked, all fine" calls `dismissHrCheck('unpaid:<uuid>')`.
  - `mute and unmute`: the reconciliation row's mute button calls `muteReconciliation('e1')`; the muted list's button calls `unmuteReconciliation('e1')`.
  - `empty state`.
  - `HrSection shows checks tab with badge for admin and personal, not for member`: the badge text is `3` for 3 items; a member sees no tab and `fetchHrChecks` is not called.
  - `PayrollTab banner for selected month` and `PayrollTab reads period from the url`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/web && npx jest src/components/hr --silent`
Expected: FAIL.

- [ ] **Step 3: Implement**, with i18n strings in en, pl and ru.

- [ ] **Step 4: Run to verify they pass and lint**

Run: `cd packages/web && npx jest src/components/hr --silent && npx tsc --noEmit && npx eslint src/components/hr src/hooks/useHr.ts src/lib/api/hr.ts src/types/hr.types.ts`
Expected: PASS, tsc clean, eslint with 0 errors and 0 new warnings (run without `--quiet`).

- [ ] **Step 5: Commit**

```bash
git checkout -- packages/web/tsconfig.tsbuildinfo
git add packages/web/src/types/hr.types.ts packages/web/src/lib/api/endpoints.ts packages/web/src/lib/api/hr.ts packages/web/src/hooks/useHr.ts packages/web/src/components/hr packages/web/src/i18n/locales
git commit -m "feat(web): HR checks tab with badge and payroll banner"
```

### Task 9: Help topic and docs; full verification

**Files:**
- Modify: `packages/api/src/data/help-topics/meta.json` (add `{ "slug": "hr-payroll-checks", "category": "wfirma", "order": 7, "isFeatured": false }`), `packages/api/src/data/help-topics/{pl,en,ru}.json`, `docs/wiki/hr.md`, `docs/AI_AGENTS.md` (row for `list_hr_checks`), `CHANGELOG.md`, `CLAUDE.md` (HR checks line under Key Patterns; tool count "up to 93")

- [ ] **Step 1: Write the help topic** in the existing JSON shape (copy the fields of `hr-wfirma-import`). It covers what each check means, the 10th rule with the "upload a fresh Pozycje" note, "Checked, all fine", "Don't reconcile this employee", and who gets notifications. Update the docs listed above.

- [ ] **Step 2: Run the help-topic test**

Run: `cd packages/api && npx jest src/data/help-topics --silent`
Expected: PASS.

- [ ] **Step 3: Full verification**

Run: `cd packages/api && npx jest --silent 2>&1 | tail -5 && npx tsc --noEmit -p . && npx eslint src --quiet; cd ../web && npx jest --silent 2>&1 | tail -5 && npx tsc --noEmit && npx eslint src --max-warnings 20`
Expected: all suites pass (api ≥ 1563 + new, web ≥ 336 + new), tsc clean, api eslint clean, web eslint within 20 warnings with none from this branch.

- [ ] **Step 4: Commit**

```bash
git add packages/api/src/data/help-topics docs/wiki/hr.md docs/AI_AGENTS.md CHANGELOG.md CLAUDE.md
git commit -m "docs: HR payroll checks help topic, wiki and changelog"
```
