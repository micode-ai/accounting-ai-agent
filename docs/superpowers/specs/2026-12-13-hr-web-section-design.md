# HR web section `/hr` — design

Step 2 of the HR initiative (1. wFirma import/export — done, AIA-149; 2. this; 3. anomaly checks; 4. payslip PDF).

## Intent

Today HR lives only in the chat and Telegram. The organization admin is the company's accountant: they close the month (import the wFirma payroll file, check it, mark payouts), and they also enter data by hand (employees, contracts, payrolls, absences). Employees should see their own payslips and yearly total without asking the accountant. The section gives both a screen.

Success: an accountant closes a month without the chat; an employee opens `/hr` and sees their payslips for the year.

## Roles (server-enforced, unchanged rules from `resolveHrAccess`)

| Caller | Sees in `/hr` |
|---|---|
| Organization admin | Admin screen: all organization HR data, can write |
| Organization member, card linked | "My payslips" screen: own payslips, yearly total, own vacation balance; read-only |
| Organization member, no card linked | Text: ask the administrator to link your employee card |
| No organization | Admin screen over own personal records (as in the chat today) |

**Members never receive employer cost.** `totalEmployerCost`, `zusEmployerTotal` and the employer-side ZUS components are removed on the server (not hidden in the UI) from every payroll row the caller cannot write — keyed by record, not by screen, so a member never sees it anywhere. Applies to `GET /api/hr/payroll` and any new endpoint returning payroll rows. *(My call.)*

**Scope of the admin screen: organization data only** (like the wFirma import, `aggregateWhere`/`historyWhere`), never mixed with the admin's personal records. A member's own personal records (allowed by `resolveHrAccess`) are not shown in `/hr`; they stay reachable through the chat. *(My call.)*

**Former employees:** payroll reads in `/hr` use the history scope, so a deleted employee's past payroll stays in the month table and totals, labelled "former"; a member whose linked card was deleted still sees their payslips. *(My call; changes `GET /api/hr/payroll` from `employeeWhere` to `historyWhere` for payroll rows.)*

## Owner-admin and JDG (raised by the user)

Often the admin **is** the founder (paid as a board member under uchwała or on a contract) or the business is a **JDG** (sole proprietorship). Consequences:

- **Admin with their own card.** The admin may link a card to themselves (they are an active organization member). Their rows appear in the admin Payroll tab labelled "you", and an extra tab **"My payslips"** (the member screen component) appears for any admin or personal user who has a card linked to them: their yearly total is what they need for their own PIT. They still see employer cost there (they can write the record).
- **"Calculate month" includes the founder's board_resolution contract** like anyone else's.
- **JDG / no organization** (role `personal`): same admin screen over own records; organization-only controls (link a card to a member, member wording) are hidden. The owner's own ZUS/health contributions are not payroll and are not shown in `/hr`.
- A JDG owner who created an organization (for example to share chats with an accountant) is an organization admin: everything above applies, and whoever is the organization admin (owner or accountant) gets the admin screen.

*(My calls, following the user's remark.)*

## Goals

- Admin screen with tabs, chosen layout "A" (month-first):
  - **Payroll** (default tab): month picker (default current month), table per person — gross, net, tax, ZUS, employer cost, paid (date or "mark paid" button), totals row. wFirma rows labelled "(wFirma)" and read-only; null tax/ZUS shows "not in the file". Buttons: "Calculate month", "Upload from wFirma" (goes to Import), delete a calculated row.
  - **Employees**: list with search; former (deleted) shown separately; add/edit form; delete; card link to an organization member by email with the existing link suggestion; "Export CSV for wFirma".
  - **Contracts**: list (filter by employee/status), add/edit form, terminate, PIT-2 toggle. wFirma contracts read-only except PIT-2 and notes (server already enforces).
  - **Absences**: list, add/edit/delete, vacation balance per employee for a year.
  - **Vacation entitlement per employee** (decided with the user): new field `Employee.vacationEntitlementDays` (20 | 26, nullable; null = 26 as today), set in the employee form; the balance uses it unless the caller passes `entitlementDays`. Migration needed.
  - **Import**: upload a wFirma file (.xlsx/.csv), import history (`GET /api/hr/imports`) with the summary, and resolving held rows in the UI: per row "this is <employee>" (select), "create", "skip" → `POST /api/hr/imports/:id/confirm`.
- Member screen "My payslips": year picker, months table — gross, ZUS (employee), tax, net, paid date; yearly total row; own vacation balance.
- **Calculate month** (admin): server previews payroll for contracts of type `employment`, `mandate_contract` and `board_resolution` with `status = 'active'` whose dates overlap the month (start ≤ month end, end null or ≥ month start); `work_contract` and `dividend` are one-off and entered individually (decided with the user). It skips employees whose month already has a wFirma record and contracts that already have a record for that month (listed as skipped with reason); the admin can untick rows and adjust bonuses/deductions per row, then saves the ticked rows in one transaction (all or nothing).
- Sidebar link "HR" ("Kadry" / "Кадры") in the chat sidebar next to KSeF, shown to every logged-in user; an empty section explains what to do (admin: add an employee or upload a wFirma file; unlinked member: the text above).
- pl/en/ru translations.

## Non-goals

- Payslip PDF (step 4) and anomaly checks (step 3).
- Editing wFirma-imported payroll or contracts beyond what the server allows today.
- A member editing anything.
- Mobile-specific layout beyond responsive tables (horizontal scroll is acceptable).
- Changing payroll calculation rules.

## Anti-goals

- A member ever receiving employer cost or another person's data in any response.
- "Calculate month" overwriting or duplicating a month that wFirma already owns.
- A partially saved month after a failed save.

## Approaches considered

1. **Tabs layout** — A: tabs by data type, month-first payroll (chosen by the user); B: people list + person card with payroll as a separate button (rejected: the accountant's routine is closing a month, not browsing one person).
2. **Routing** — (a) one page `/hr` with the tab in the query string `?tab=payroll|employees|contracts|absences|import` (chosen: shareable links, back button works, little duplication); (b) nested routes `/hr/payroll` etc. (rejected: more files and repeated header for no gain now).
3. **Calculate month** — (a) server endpoints for preview and atomic batch save (chosen); (b) web loops over the existing per-contract calculate/save (rejected: a dropped connection leaves half a month saved).

## Server additions

- `GET /api/hr/access` → `{ role: 'admin' | 'member' | 'personal', linkedEmployeeId: string | null }` from `resolveHrAccess` (`personal` = no organization; behaves as admin over own records).
- Member payroll redaction (see Roles), in one place used by every payroll-returning route.
- `GET /api/hr/vacation-balance?employeeId=&year=` → existing `getVacationBalance` using the employee's stored entitlement (member: only their linked card; otherwise not found). `update_employee` / `PUT /api/hr/employees/:id` accept `vacationEntitlementDays`; the `get_vacation_balance` tool uses the stored value when `entitlementDays` is not given.
- `POST /api/hr/payroll/calculate-month` `{ period: 'YYYY-MM' }` → `{ rows: [{ contractId, employeeId, employeeName, contractType, calculation }], skipped: [{ employeeId, employeeName, contractId?, reason: 'wfirma_record' | 'already_saved' }] }`. Admin only.
- `POST /api/hr/payroll/batch` `{ period, rows: [{ contractId, bonuses?, deductions? }] }` → saves all in one transaction using the same calculation as `savePayrollRecord`; any refusal (wFirma record, already saved, contract not visible) aborts the whole batch with that error code. Duplicates are already prevented by the payroll unique key (employee + contract + period + list, list '' for calculated rows) from AIA-149; a unique violation maps to `already_saved`. Admin only. Year-to-date inputs (32% threshold, ZUS cap) computed per row in contract order within the batch so earlier rows of the same month count.

## Web structure (my call, follows `/ksef`)

- `app/hr/page.tsx` (ProtectedRoute) → `components/hr/HrSection.tsx` picks the screen from `GET /api/hr/access`.
- `components/hr/` — `PayrollTab`, `CalculateMonthDialog`, `EmployeesTab`, `EmployeeForm`, `ContractsTab`, `ContractForm`, `AbsencesTab`, `AbsenceForm`, `ImportTab`, `HeldRowsResolver`, `MyPayslips`.
- `lib/api/hr.ts` (extend `hr-import.ts` or merge into it) + React Query hooks `hooks/useHr*.ts`; mutations invalidate the affected lists.
- Translations in a new `hr` block of `web/src/i18n/locales/{en,pl,ru}.json`; money formatted with the locale (`Intl.NumberFormat`, PLN).

## Constraints

- Every HR read/write goes through `resolveHrAccess` (CLAUDE.md); not-visible = 404, member write = 403 `hr_admin_only`.
- wFirma records read-only (409 `hr_wfirma_record`) — the UI hides edit controls for them and still handles the 409.
- Tax/ZUS null = "not in the file", never shown as 0.
- Never log names, PESEL or amounts.
- Web tests in Jest + Testing Library (existing pattern); API tests mock Prisma.

## Left to the builder

- Exact form fields follow the existing Zod schemas in `routes/hr.routes.ts`.
- Visual details follow existing pages (`/ksef`, dashboard) and Tailwind classes there.
- Empty, loading and error states for each tab.
