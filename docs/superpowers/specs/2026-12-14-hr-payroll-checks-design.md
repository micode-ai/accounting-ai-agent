# HR payroll checks — design

Step 3 of the HR initiative: 1. wFirma import/export (AIA-149, done), 2. web `/hr` (AIA-150, done), 3. this, 4. payslip PDF.

## Intent

The organization admin is the company's accountant. They close the payroll month by importing the wFirma payroll file or by calculating it here, then they check it and track payouts. Mistakes slip through: a wFirma figure that does not add up, a forgotten month, a typo in gross, a salary nobody paid by the 10th, a re-imported file that silently changed amounts. The section should point at these, and the two urgent ones should reach the admin outside the app.

Success:
- The admin opens `/hr` and sees a short list of things to look at, each with a reason and a link to the row.
- The list disappears as the data is fixed or the admin marks an item as checked.
- An unpaid salary after the 10th reaches them in Telegram and push, once.

## Who

- Checks are shown and sent to **admins only**: organization admins, or the owner of personal records (JDG, no organization).
- Members never see them. The checks work on organization data (the `/hr` scope: `historyWhere` for an admin, personal records for a JDG).
- Notifications go to every admin of the organization who has Telegram linked or push enabled.

## The six checks (agreed in the AIA-149 design)

**Period = month worked.** The wFirma list number ("1/12/2026") names the salary month; observed lists are paid at the end of that month (e.g. list 1/1/2026 with payout date 2026-01-31). The import's fallback period from the payout date is rare and accepted as-is. *(My call.)*

**Several lists per contract in one month** (e.g. a separate bonus list; `PayrollRecord` is unique per `externalList`). Checks 1, 2 and 4 work on the **month total per contract** (sum of its rows); check 5 makes one item per unpaid row, with the list number in the key. Keys therefore include the contract id, and the list for check 5. *(My call.)*

Each check produces items. An item has:
- a **stable key**: `type:employeeId:period`, plus the contract id where one employee can have several contracts in a month;
- a severity (`urgent` / `normal`);
- the employee, period and short facts. Figures go only into the UI. Logs and notifications carry no amounts or names beyond what an admin's own Telegram already shows: name + month, no amounts.

1. **Reconciliation** (normal). For a wFirma payroll row, recompute tax, employee ZUS and net with our calculator from the imported gross and the contract. Flag when any figure differs from wFirma by more than 1 zł.
   - Fields that are null ("not in the file") are not compared.
   - Skip the row (no item) when we cannot reproduce it reliably:
     - the employee has a `sick_leave` or `maternity` absence overlapping that month (the wFirma file's sick-pay column is not imported);
     - the contract type is `dividend`;
     - the contract is missing;
     - **year-to-date is incomplete**: for that employee, some month of the year before M (from January, or from the month of their first contract start in that year) has no payroll row. Our tax bracket and ZUS cap depend on YTD, so a gap would make every later month look wrong (e.g. an organization that started using the module mid-year);
     - the admin **muted reconciliation for this employee** ("don't reconcile this employee"). This covers what the calculator does not model: PIT-0 under 26, PPK, student ZUS exemption on zlecenie, raised KUP, deductions (komornik, advances). One click, stays until undone. *(Chosen by the user over "ZUS only" and "model these cases in the calculator".)*
   - The item shows "wFirma vs our calculation" per differing figure.
2. **Missing month** (normal). An `active` contract of a monthly type (`employment`, `mandate_contract`, `board_resolution`, same as calculate month) overlapping month M has no payroll row for M. Raised from the 11th of month M+1. The first month checked is the later of the contract start and the month of the first payroll row of that organization/scope, so no backfill noise for history before the module was used.
3. **Unknown person** (normal). An import has held rows (`needs_confirmation`). One item per import, linking to the Import tab. No new logic.
4. **Gross jump** (normal). Gross of month M without bonuses (`grossAmount - bonuses`) differs from M-1 by more than 20% for the same contract. Skipped when:
   - the contract's `baseSalaryGross` or `updatedAt` changed between the two months, as far as we can tell (contract updated after M-1's row was created);
   - either month has a sick/maternity absence;
   - either row is the contract's first or last month (partial month).
5. **Not paid by the 10th** (urgent). A payroll row of month M with `paidAt` null after the 10th of M+1 (statutory payout deadline, Labour Code art. 85).
   - **wFirma rows.** Payout status comes from the file (`Zapłacono`/`Pozostało`, already imported since AIA-149). The item is **urgent** only if a payroll file covering M was imported after the 10th of M+1 and the row still shows `Pozostało > 0`.
   - **No fresh wFirma file.** If the last import covering M is older than that, there is no urgent item. Instead there is one normal item per month: "payout status as of <import date>: upload a fresh Pozycje file". It is sent once as a soft Telegram/push nudge on the 11th, not repeated daily.
   - **Our calculated rows.** Urgent when unpaid after the 10th (the admin marks them paid in `/hr`).
6. **Re-import changed amounts** (urgent). When an import overwrites an existing wFirma payroll row with different gross, net, tax or ZUS, it records the previous and new values. The item shows old → new and links to the import. It stays until the admin marks it checked.

## Approaches considered

- **A. Compute on every request, store only dismissals.** Simple, always current. But notifications need a memory of what was sent, and check 6 cannot be computed after the fact, because the old figures are overwritten.
- **B. Anomaly table filled by a daily job and by imports** (open/dismissed/resolved rows). History for free, but rows go stale between runs, and "resolve what disappeared" logic is error-prone.
- **C. Hybrid (chosen by the user).** A pure detector computes the current items from data. A small state table keyed by the stable item key holds only admin dismissals and notification bookkeeping. Imports persist the before/after values for check 6 as data the detector reads. This is how `RemindersService` already works (stable keys, rows never regenerated). Items vanish by themselves when the data is fixed, and nothing is sent twice.

## Design (C)

- **Detector**: a pure module (`services/hr/checks/detector.ts`), no I/O and no clock. Input is a snapshot (payroll rows, contracts, absences, imports with their covered periods and dates, recorded re-import changes, `today`). Output is the item list. Tests drive it directly.
- **Snapshot loader + service** (`HrChecksService`): loads the snapshot in the caller's admin scope via `resolveHrAccess`, runs the detector, removes dismissed items and returns the rest. Non-admins get 403 `hr_admin_only`.
- **State table** `HrCheckState`, keyed by scope (organization id, or user id for personal) + item key:
  - `dismissedAt`, `dismissedBy` — "checked, all fine";
  - `notifiedAt` — the urgent send, or the soft nudge for check 5b.
  - The reconciliation mute is a state row with key `mute:reconciliation:<employeeId>` (no schema change to `Employee`).
  - A dismissed item never comes back under the same key. A **new** re-import change gets a new key: the key includes the import id for check 6.
- **Re-import changes**: the wFirma import, when it updates a payroll row's amounts, stores `{ payrollRecordId, employeeId, period, importId, before, after }` (amount fields only; no PESEL, no names). Storage is a JSON column on `HrImport` (`changes`) or a small table, the builder's call. The covered periods of a payroll import are also recorded (`summary.periods` or a column), for check 5.
- **REST**:
  - `GET /api/hr/checks` returns the item list with a count by severity;
  - `POST /api/hr/checks/:key/dismiss`;
  - `DELETE /api/hr/checks/:key/dismiss` (undo);
  - `POST` / `DELETE /api/hr/checks/mute/:employeeId` (reconciliation mute; the item offers "Don't reconcile this employee", and muted employees are listed at the bottom of the Checks tab with an undo).
- **Web**: a new tab **"Checks"** in `/hr` for admins (and the JDG owner), with a badge showing the count of open items. Each item shows the employee, month, reason in plain words, the figures, a link to the relevant tab/row, and "Checked, all fine". The Payroll tab shows a one-line banner "N checks for this month" linking to the tab. *(My call; the user did not ask for a specific placement.)*
- **Notifications**: the hourly `TaxDeadlineReminderService` tick (or a sibling scheduler started in `index.ts`, the builder's call) runs once a day at the reminder hour. For each scope with admins, it computes the items and sends urgent items not yet notified, plus the 5b nudge, to each admin via Telegram DM and Web Push. Each channel runs only when available. One message per admin per day, listing the items briefly ("3 HR checks need you: unpaid November salary — Anna N.; …" + link to `/hr?tab=checks`). Then `notifiedAt` is set. Telegram text and push payloads carry no amounts.
- **Chat**: an AI tool `list_hr_checks` (admin only) so "is payroll OK?" works in chat and Telegram. Read-only.
- **i18n**: pl/en/ru for UI, notifications and tool output. Help topic: extend `hr-wfirma-import` or add `hr-payroll-checks`.

## Goals / non-goals / anti-goals

- Goals: the six checks, shown in `/hr`, urgent ones pushed once, dismissible, plus a chat tool.
- Non-goals:
  - matching bank transactions (AI Budget) for our calculated rows — possible later;
  - changing payroll calculation rules;
  - checks for members;
  - email notifications;
  - configurable thresholds (20%, 1 zł and the 10th are constants).
- Anti-goals:
  - a daily stream of false "unpaid" alarms (hence 5a/5b);
  - an item that reappears after the admin dismissed it;
  - notifying a member;
  - amounts or PESEL in logs or notification payloads;
  - a check that flags months before the module held any data.

## Constraints

- All reads through `resolveHrAccess`; checks use the admin's organization scope.
- Polish salary payout deadline: the 10th of the following month.
- Re-import diff must be captured at write time: the import overwrites in place.
- Respect the existing notification switches on both channels: Telegram only when `TelegramLink.reminderEnabled`, push only when `pushRemindersEnabled` with subscriptions. A user who turned reminders off gets no HR messages either; the items still show in `/hr`. *(My call.)*

## Left to the builder

- Where the re-import changes and covered periods live (JSON on `HrImport` vs a table).
- Whether notifications ride the existing scheduler or a sibling one.
- The reconciliation helper's exact shape. A calculation from a fixed gross may need a small calculator entry point; the YTD inputs come from earlier months as in `calculatePayroll`.
- Exact wording of items and messages within the rules above.
