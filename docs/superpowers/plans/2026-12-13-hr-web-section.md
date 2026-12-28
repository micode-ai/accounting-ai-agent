# HR Web Section `/hr` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A web `/hr` section: the admin (accountant or owner) closes and enters the month in tabs; an employee sees their own payslips, yearly total and vacation balance without employer cost.

**Architecture:** Server first: an access endpoint, employer-cost redaction inside `PayrollService` (so chat and REST both get it), history-scoped payroll reads, a stored vacation entitlement, and "calculate month" preview + atomic batch save. Then one Next.js page `/hr` with the tab in `?tab=`, components in `components/hr/`, React Query over the REST API.

**Tech Stack:** Express, Prisma, Zod, Jest (API, Prisma mocked); Next.js 15, React 19, React Query, Tailwind, Jest + Testing Library (web).

**Spec:** `docs/superpowers/specs/2026-12-13-hr-web-section-design.md`

## Global Constraints

- Every HR read/write goes through `resolveHrAccess`; not-visible = 404, member write = 403 `hr_admin_only`.
- Members never receive employer cost: `totalEmployerCost`, `zusEmployerTotal`, `zusEmerytalneEmployer`, `zusRentoweEmployer`, `zusWypadkowe`, `zusFP`, `zusFGSP` are null in every payroll row the caller cannot write — removed on the server.
- Admin screen = organization data only; personal records of org users are not in `/hr`.
- wFirma records read-only (409 `hr_wfirma_record`); tax/ZUS null shows "not in the file", never 0.
- Calculate month: types `employment`, `mandate_contract`, `board_resolution`; `status = 'active'`; start ≤ month end and (end null or end ≥ month start).
- Vacation entitlement: `Employee.vacationEntitlementDays` 20 | 26, null = 26.
- Never log names, PESEL or amounts. Files CRLF; never run `prisma format`.
- pl/en/ru for every new string.

## Review Focus

1. An admin who linked a card to themselves (founder on uchwała) → "My payslips" tab appears and shows employer cost; a member asking the chat `get_payroll_records` gets no employer cost either.
2. Calculate month where one employee already has a wFirma record that month → that employee listed as skipped `wfirma_record`, the others saved.
3. Batch save where one row hits the unique key (saved meanwhile in another tab) → nothing saved, 409 `already_saved`, the dialog shows the error and can re-preview.
4. A member whose linked card was soft-deleted → still sees their payslips (history scope), not the "ask to link" text.
5. A month with more than 20 payroll rows → the month table shows all of them (the list default limit is 20).

---

### Task 1: Access endpoint and stored vacation entitlement

**Files:**
- Modify: `packages/api/prisma/schema.prisma` (Employee: `vacationEntitlementDays Int?`)
- Create: `packages/api/prisma/migrations/20261215100000_hr_vacation_entitlement/migration.sql`
- Modify: `packages/api/src/services/hr/hr.service.ts`, `absence.service.ts`, `employee.service.ts` (accept the field), `packages/api/src/routes/hr.routes.ts`, `packages/api/src/services/ai-chat/tools/hr-absences.tools.ts` (`get_vacation_balance` uses stored value), `hr.tools.ts` (`update_employee` accepts `vacationEntitlementDays`)
- Test: `packages/api/src/routes/__tests__/hr.routes.web.test.ts`, `packages/api/src/services/hr/__tests__/vacation-entitlement.test.ts`

**Interfaces:**
- Produces: `GET /api/hr/access` → `{ role: 'admin' | 'member' | 'personal', linkedEmployeeId: string | null }`; `HRService.getAccessInfo(userId)`.
- Produces: `GET /api/hr/vacation-balance?employeeId&year` → `{ employeeId, year, totalEntitlement, usedDays, remaining }`.
- Produces: `vacationEntitlementDays` accepted by `POST/PUT /api/hr/employees` (Zod `z.union([z.literal(20), z.literal(26)]).nullable().optional()`).

- [ ] **Step 1: Write the failing tests**

```ts
// hr.routes.web.test.ts (mock hrService like hr.routes.import.test.ts)
it('GET /access returns admin with the card linked to the caller', ...) // { role: 'admin', linkedEmployeeId: 'e1' }
it('GET /access returns member with null when no card is linked', ...)
it('GET /access returns personal without an organization', ...)
it('GET /vacation-balance requires employeeId and year (400)', ...)
it('GET /vacation-balance maps a not-visible employee to 404', ...)
it('PUT /employees/:id rejects vacationEntitlementDays 25 (400)', ...)
// vacation-entitlement.test.ts
it('balance uses the stored 20 days when no entitlement is passed', ...)   // totalEntitlement 20
it('balance falls back to 26 when the stored value is null', ...)
it('an explicit entitlementDays argument wins over the stored value', ...)
```

`getAccessInfo`: role `personal` when `organizationId` null, else `admin`/`member` by `isOrgAdmin`; `linkedEmployeeId` = first employee in `historyWhere` with `linkedUserId = userId` (org only, else null).

- [ ] **Step 2: Run, expect FAIL** — `cd packages/api && npx jest hr.routes.web vacation-entitlement` → route 404s / wrong totals.
- [ ] **Step 3: Implement** schema field + migration (`ALTER TABLE "employees" ADD COLUMN "vacationEntitlementDays" INTEGER;`, check with the shadow-DB `migrate diff`), `getAccessInfo`, the route, `getVacationBalance(access, employeeId, year, entitlementDays?)` reading the stored value when the argument is undefined, field in employee create/update and in the two tools.
- [ ] **Step 4: Run, expect PASS**, plus `npx jest src/services/hr src/routes/__tests__/hr src/services/ai-chat/__tests__/hr` and `npx tsc --noEmit -p .`.
- [ ] **Step 5: Commit** `feat(api): HR access info and stored vacation entitlement`

### Task 2: Payroll reads — redaction, history scope, limit

**Files:**
- Modify: `packages/api/src/services/hr/payroll.service.ts` (`getPayrollRecords`), `packages/api/src/routes/hr.routes.ts` (`GET /payroll` passes `limit` ≤ 500, `year`)
- Create: `packages/api/src/services/hr/payroll-redaction.ts`
- Test: `packages/api/src/services/hr/__tests__/payroll-redaction.test.ts`

**Interfaces:**
- Produces: `redactEmployerCost<T extends PayrollLike>(record: T, access: HrAccess): T` — nulls the seven employer fields when `!access.canWrite(record.employee)`.
- Produces: `getPayrollRecords` uses `employee: access.historyWhere` and returns rows passed through `redactEmployerCost`; each row's `employee.deletedAt` stays available so the UI can label "former".

- [ ] **Step 1: Write the failing tests**

```ts
it('a member gets payroll rows with all seven employer fields null', ...)
it('an admin keeps employer cost', ...)
it('a member whose linked card is soft-deleted still gets their rows (historyWhere)', ...) // findMany where.employee === member.historyWhere
it('the chat tool get_payroll_records shows no employer cost to a member', ...) // formatter output lacks the cost column value
it('GET /payroll passes limit up to 500 and rejects 501', ...)
```

- [ ] **Step 2: Run, expect FAIL** — `npx jest payroll-redaction`.
- [ ] **Step 3: Implement** the helper and wire it; formatter hides the employer-cost column when every value is null.
- [ ] **Step 4: Run, expect PASS** + HR suites + tsc.
- [ ] **Step 5: Commit** `feat(api): redact employer cost for members, keep former employees' payroll`

### Task 3: Calculate month — preview and atomic batch save

**Files:**
- Create: `packages/api/src/services/hr/payroll-month.service.ts`
- Modify: `payroll.service.ts` (extract `buildPayrollData(access, contract, period, bonuses, deductions, db)` used by `savePayrollRecord` and the batch), `hr.service.ts` facade, `hr.routes.ts`
- Test: `packages/api/src/services/hr/__tests__/payroll-month.test.ts`, routes test in `hr.routes.web.test.ts`

**Interfaces:**
- Produces: `PayrollMonthService.preview(access, period): Promise<{ rows: MonthRow[]; skipped: MonthSkip[] }>` with `MonthRow = { contractId, employeeId, employeeName, contractType, calculation: PayrollCalculation }`, `MonthSkip = { employeeId, employeeName, contractId: string | null, reason: 'wfirma_record' | 'already_saved' }`.
- Produces: `PayrollMonthService.saveBatch(access, period, rows: { contractId: string; bonuses?: number; deductions?: number }[]): Promise<{ saved: number }>`; errors `HrWfirmaRecordError`, `PayrollAlreadySavedError` (code `already_saved`), `HrAdminOnlyError`, not visible → `hr_contract_not_found` (404).
- Produces: `POST /api/hr/payroll/calculate-month` `{ period }`, `POST /api/hr/payroll/batch` `{ period, rows }` (rows 1..200), admin only.

- [ ] **Step 1: Write the failing tests**

```ts
it('preview includes active employment, mandate and board contracts overlapping the month', ...)
it('preview excludes work_contract, dividend, draft, and contracts ending before the month', ...)
it('preview lists an employee with a wFirma record that month as skipped wfirma_record', ...)
it('preview lists a contract already saved for the month as skipped already_saved', ...)
it('preview is refused for a member (hr_admin_only)', ...)
it('saveBatch writes every row in one $transaction with the scope employee where', ...)
it('saveBatch aborts on a unique violation (P2002) with already_saved and writes nothing', ...)
it('saveBatch refuses the whole batch when one employee has a wFirma record', ...)
it('two rows of the same employee: the second sees the first in its year-to-date figures', ...) // getYtd reads through tx
it('POST /payroll/batch rejects an empty rows array (400)', ...)
```

Contract query: `employee: access.aggregateWhere`, `type in [...]`, `status: 'active'`, `startDate lte monthEnd`, `OR [{endDate null}, {endDate gte monthStart}]`. `getYtd` gets an optional `db` argument so the batch reads inside `tx`. Transaction `{ timeout: 60_000 }`.

- [ ] **Step 2: Run, expect FAIL** — `npx jest payroll-month hr.routes.web`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS** + `npx jest src/services/hr` (existing `savePayrollRecord` tests stay green) + tsc.
- [ ] **Step 5: Commit** `feat(api): calculate and save a whole payroll month`

### Task 4: Web shell — API client, hooks, `/hr` page, role switch, sidebar link, "My payslips"

**Files:**
- Create: `packages/web/src/lib/api/hr.ts` (merge in `hr-import.ts`, keep its exports), `packages/web/src/types/hr.types.ts`, `packages/web/src/hooks/useHr.ts`, `packages/web/src/app/hr/page.tsx`, `packages/web/src/components/hr/{HrSection,HrTabs,MyPayslips,money}.tsx`
- Modify: `packages/web/src/lib/api/endpoints.ts` (`API_ENDPOINTS.HR`), `components/chat/ChatContainer.tsx` (sidebar link "HR" under KSeF, icon `Users`), `i18n/locales/{en,pl,ru}.json` (new `hr` block)
- Test: `packages/web/src/components/hr/__tests__/HrSection.test.tsx`, `MyPayslips.test.tsx`

**Interfaces:**
- Consumes: Task 1–3 endpoints.
- Produces: hooks `useHrAccess()`, `usePayroll({ period?, year?, employeeId? })`, `useEmployees()`, `useContracts()`, `useAbsences()`, `useVacationBalance(employeeId, year)`, `useHrImports()`, mutations returning React Query `useMutation` objects that invalidate `['hr', ...]` keys. `formatPln(n: number | null, locale): string` in `money.ts` (null → `t.hr.notInFile`, handled by caller).
- Produces: `HrTabs` with tab ids `payroll | employees | contracts | absences | import | mine`, synced to `?tab=` via `useSearchParams`/`router.replace`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('admin sees the five admin tabs and Payroll by default', ...)
it('admin with a linked card also sees "My payslips"', ...)
it('member with a linked card sees only My payslips', ...)
it('member without a card sees the ask-the-administrator text', ...)
it('personal user (no organization) sees the admin tabs without member-linking controls', ...)
it('?tab=contracts opens the Contracts tab', ...)
// MyPayslips
it('shows months of the selected year with a yearly total of gross and net', ...)
it('shows "not in the file" for null tax and ZUS, never 0', ...)
it('has no employer cost column for a member', ...)
it('shows the vacation balance remaining days', ...)
```

- [ ] **Step 2: Run, expect FAIL** — `cd packages/web && npx jest src/components/hr`.
- [ ] **Step 3: Implement** (page wraps `ProtectedRoute` like `app/ksef/page.tsx`; other tabs render a placeholder until their task).
- [ ] **Step 4: Run, expect PASS** + `npx jest src/components/chat` + `npx tsc --noEmit -p .` (ignore pre-existing `tests/e2e` errors).
- [ ] **Step 5: Commit** `feat(web): HR section shell and my payslips`

### Task 5: Payroll tab and "Calculate month"

**Files:**
- Create: `packages/web/src/components/hr/{PayrollTab,CalculateMonthDialog}.tsx`
- Test: `packages/web/src/components/hr/__tests__/PayrollTab.test.tsx`, `CalculateMonthDialog.test.tsx`

**Interfaces:**
- Consumes: `usePayroll({ period, limit: 500 })`, `markPaid`, `deletePayroll`, `calculateMonth`, `saveBatch` from Task 4.

- [ ] **Step 1: Write the failing tests**

```tsx
it('lists every row of the month with a totals row (25 rows → 25 + total)', ...)
it('labels wFirma rows, hides delete for them, shows "not in the file" for null tax', ...)
it('labels a former employee and the caller's own row ("you")', ...)
it('mark paid calls PATCH and refreshes', ...)
it('delete removes a calculated row after confirmation', ...)
it('an empty month for an admin with no employees shows the add-employee / upload-from-wFirma hint', ...)
it('Upload from wFirma switches to the Import tab', ...)
// dialog
it('preview lists rows ticked and skipped rows with their reason', ...)
it('saving sends only ticked rows with edited bonuses', ...)
it('a 409 already_saved shows the error and a Re-calculate button; nothing is reported saved', ...)
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(web): HR payroll tab and calculate month`

### Task 6: Employees tab

**Files:**
- Create: `packages/web/src/components/hr/{EmployeesTab,EmployeeForm}.tsx`
- Test: `packages/web/src/components/hr/__tests__/EmployeesTab.test.tsx`

- [ ] **Step 1: Write the failing tests**

```tsx
it('lists employees with search; former employees in a separate section', ...)
it('the form creates an employee with vacation entitlement 20', ...)
it('link to a member uses the link suggestion and PUT linkedUserId; hidden for personal role', ...)
it('a 409 hr_link_taken shows the localized message', ...)
it('Export CSV for wFirma downloads from /employees/export/wfirma', ...)
```

Fields follow `createEmployeeSchema` in `hr.routes.ts`; PESEL is shown masked except the last 4 digits in the list.

- [ ] **Step 2–4:** RED, implement, GREEN.
- [ ] **Step 5: Commit** `feat(web): HR employees tab`

### Task 7: Contracts tab

**Files:**
- Create: `packages/web/src/components/hr/{ContractsTab,ContractForm}.tsx`
- Test: `packages/web/src/components/hr/__tests__/ContractsTab.test.tsx`

- [ ] **Step 1: Write the failing tests**

```tsx
it('lists contracts filtered by employee and status', ...)
it('the form creates a mandate contract', ...)
it('a wFirma contract shows only the PIT-2 and notes controls', ...)
it('terminate asks for an end date and calls PATCH terminate', ...)
```

- [ ] **Step 2–4:** RED, implement, GREEN.
- [ ] **Step 5: Commit** `feat(web): HR contracts tab`

### Task 8: Absences tab

**Files:**
- Create: `packages/web/src/components/hr/{AbsencesTab,AbsenceForm}.tsx`
- Test: `packages/web/src/components/hr/__tests__/AbsencesTab.test.tsx`

- [ ] **Step 1: Write the failing tests**

```tsx
it('lists absences and adds a vacation', ...)
it('shows the selected employee's vacation balance for the year from the stored entitlement', ...)
it('edit and delete call the API and refresh', ...)
```

- [ ] **Step 2–4:** RED, implement, GREEN.
- [ ] **Step 5: Commit** `feat(web): HR absences tab`

### Task 9: Import tab with held rows

**Files:**
- Create: `packages/web/src/components/hr/{ImportTab,HeldRowsResolver}.tsx`
- Test: `packages/web/src/components/hr/__tests__/ImportTab.test.tsx`

**Interfaces:**
- Consumes: `uploadHrImport(file, locale)`, `useHrImports()`, `confirmHrImport(importId, { assign?: {index, employeeId}[], create?: number[], skip?: number[] })`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('upload shows the summary counts of the new import', ...)
it('history lists imports with kind and status', ...)
it('a held ambiguous row offers only its candidate employees; choosing one sends assign', ...)
it('create and skip send their indexes; the import becomes applied', ...)
it('a not_hr_file upload shows the localized error', ...)
```

- [ ] **Step 2–4:** RED, implement, GREEN.
- [ ] **Step 5: Commit** `feat(web): HR import tab with held-row confirmation`

### Task 10: Docs and help

**Files:**
- Modify: `docs/wiki/hr.md`, `CHANGELOG.md`, `CLAUDE.md` (Frontend `app/hr`), `packages/api/src/data/help-topics/{en,pl,ru}.json` (topic `hr-wfirma-import`: point to the Import tab; `organization-hr-access`: employees see `/hr`), help topics test still 22.

- [ ] **Step 1:** update text; **Step 2:** `cd packages/api && npx jest src/data` PASS; full suites `npx jest --maxWorkers=2` (API) and `npx jest` (web), tsc both, `npx eslint src --ext .ts --quiet` (API).
- [ ] **Step 3: Commit** `docs: HR web section`
