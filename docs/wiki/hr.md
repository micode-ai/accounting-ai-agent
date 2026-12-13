# HR Module

## What this is
Employee management, contract lifecycle, payroll calculations, and absence tracking — all within the platform so the AI agent can answer HR queries and generate payslip data without leaving the chat.

## Entry points
- `packages/api/src/services/hr/hr.service.ts` — `HRService`: employees, contracts, payroll, absences (all filtered by `userId`)
- `packages/api/src/services/hr/payroll-calculator.ts` — pure functions for Polish payroll math (employment, mandate, work contract, board resolution, dividend)
- `packages/api/src/services/hr/tax-config.ts` — one `TaxConfig` per fiscal year (`TAX_CONFIG_2026`, `TAX_CONFIG_2027`); `getTaxConfig(year)` picks the payroll period's year
- `packages/api/src/routes/hr.routes.ts` — `/api/hr/*` REST endpoints
- `packages/api/src/services/ai-chat/tools/hr.tools.ts` — AI tools that delegate to `HRService`
- `packages/api/src/services/ai-chat/formatters/hr.formatter.ts` — markdown formatter for HR data

## Key concepts
- **Contract types** — `employment`, `mandate_contract` (umowa zlecenie), `work_contract` (umowa o dzieło), `board_resolution` (uchwała zarządu), `dividend`; each has its own payroll calculation function.
- **Access (`services/hr/hr-access.ts`)** — every HR query goes through `resolveHrAccess(prisma, userId)`:
  | Caller | Sees | Writes |
  |---|---|---|
  | No active organization | own personal records (`organizationId` null) | own personal records |
  | Organization admin | all records of the organization + own personal | same |
  | Organization member | the organization card linked to them (`linkedUserId`) + own personal | own personal only |
  Records outside the read filter answer as not found (REST 404); a member writing organization data gets `HrAdminOnlyError` (REST 403 `hr_admin_only`, tools: localized `hr.adminOnly`). Company figures use `aggregateWhere` (`get_hr_summary`) or `historyWhere` (HR level of `get_salary_costs`, keeps payroll of employees deleted later): admins count organization records only, members their linked card only. Employee search is combined with the access filter via `AND`, never replacing its `OR`.
- **Linking** — the admin links an organization card to an active member of the same organization (`PUT /api/hr/employees/:id` `{ linkedUserId }`, `null` unlinks; chat: `update_employee` `linkedUserEmail`). One card per member (409 `hr_link_taken`); not an active member or not an organization card: 400 `hr_link_invalid`. `GET /api/hr/employees/:id/link-suggestion` returns the member whose email matches the card's email.
- **Organization records and account deletion** — creating an employee while in an organization makes an organization record (admin only). `Employee.userId` (creator) is `ON DELETE SET NULL`, so deleting an admin's account keeps organization HR data; `AdminService.hardDeleteUser` deletes the user's personal HR records explicitly. When an organization empties, its HR data never stays behind for a stranger to claim: the last active admin leaving takes the organization HR records back as personal ones; hard-deleting the last active member deletes them; an orphaned organization that still holds HR records is joined as pending, not as admin. Migration `20261213100000_hr_org_access` moved existing employees of active organization admins into their organization; employees of non-admin members stayed personal.
- **Not filtered:** shared conversations (sharing a chat with payroll answers is the admin's decision) and financial statements (RZiS line B.III stays visible to all members) — decided with the product owner, see the spec `docs/superpowers/specs/2026-12-13-hr-org-access-design.md`.
- **Pure payroll functions** — `payroll-calculator.ts` is stateless; receives gross/net amount + `TaxConfig` and returns a `PayrollCalculation` breakdown.
- **Polish tax config per year** — `PayrollService.calculatePayroll` uses `getTaxConfig(<period year>)`. A year without its own config falls back to the closest known one and logs a warning, so add the new year's config (usually after the November ZUS cap announcement) to `TAX_CONFIGS` in `tax-config.ts`. Keep the sources in the config's comment.
- **2027 figures** — only the annual ZUS cap changes: 300,990 zł (2026: 282,600 zł), MRPiPS announcement of 3 Nov 2026 ([SerwisKadrowego.pl](https://serwiskadrowego.pl/2026/11/roczne-ograniczenie-limit-30-krotnosci-podstawy-wymiaru-skladek-zus-w-2027-r/), [nais.co](https://www.nais.co/pl/blog/zmiany-dla-hr-od-1-stycznia-2027)). PIT stays 12%/32% at 120,000 zł; the threshold amendment was vetoed in Nov 2026 ([Akademia LTCA](https://akademialtca.pl/blog/weto-prezydenta-zatrzymuje-nowelizacje-pit-cit-i-ryczaltu-co-zostaje-bez-zmian-od-2027-r)). Kwota wolna, KUP, ZUS rates and the 19% dividend tax are unchanged; wypadkowe is a single default rate (1.67%) for all payers.
- **PIT advance rules** (`payroll-calculator.ts`, sources in the help topic `taxes-payroll-calculation`):
  - Umowa o pracę (art. 32): 12% while the employment tax base at this payer since 1 January stays within 120,000 zł, 32% on the excess (the crossing month is split). The year-to-date tax base comes from earlier saved payrolls of `employment` contracts only ([money.pl](https://direct.money.pl/artykuly/porady/wielu-polakow-wciaz-zle-rozumie-drugi-prog-podatkowy-32-nie-obejmuje-calej-pensji)).
  - Uchwała / powołanie (art. 13 pkt 7), umowa zlecenie and umowa o dzieło (art. 13 pkt 8): flat 12% all year, no 32% advance (art. 41 ust. 1; 32% only on the taxpayer's request, not supported) ([poradnikprzedsiebiorcy.pl](https://poradnikprzedsiebiorcy.pl/-wynagrodzenie-czlonka-zarzadu-rozliczenie), [SD Worx](https://www.sdworx.pl/pl-pl/blog/place/podatek-od-umowy-zlecenia)).
  - The 300 zł monthly reduction applies only with PIT-2: contract field `pit2Filed` (default true) ([SD Worx](https://www.sdworx.pl/pl-pl/blog/place/pit-2-umowa-zlecenie)).
  - Zlecenie KUP 20%/50% is computed from gross minus the employee social ZUS (art. 22 ust. 9 pkt 4) ([money.pl](https://www.money.pl/firma/wiadomosci/koszty-uzyskania-przychodu-umowa-zlecenie-szczegolowe-skladniki-6352175323293313a.html)).
  - Dividend tax (19%) is rounded to full zloty.
  - ZUS annual cap: year-to-date gross of `employment` and `mandate_contract` payrolls only, applied to both contract types.
  - Updates never move a contract or absence to another employee (`employeeId` is dropped in `updateContract` / `updateAbsence`).
  - Not modelled: voluntary chorobowe on zlecenie (always charged), students under 26, ulga dla młodych, FP/FGŚP exemptions, the ≤200 zł flat-tax rule for small contracts, per-company wypadkowe rate.
- **Paid status** — `paidAt` on `PayrollRecord`; set via `PATCH /api/hr/payroll/:id/paid` (`{ paid?: boolean, paidAt?: date }`) or the `mark_payroll_paid` tool.
- **Vacation balance** — `get_vacation_balance` takes `entitlementDays` (Labour Code art. 154: 20 days below 10 years of service incl. schooling, 26 from 10 years; default 26) ([infor.pl](https://kadry.infor.pl/kodeks-pracy/urlopy-pracownicze/684394,Jaki-jest-wymiar-urlopu-pracownika-art154.html)).
- **Scope of the data** — the module knows payrolls saved in this app and payrolls imported from wFirma files (there is no wFirma payroll API and no web UI yet; it is used through the chat and Telegram). `get_payroll_records` says so on an empty result; salary totals come from `get_salary_costs` (interim RZiS line B.III first, see `docs/FINANCIAL_STATEMENTS.md`).
- **wFirma import / export** (`services/hr/wfirma-import/`, spec `docs/superpowers/specs/2026-12-13-hr-wfirma-import-design.md`):
  - Files: the three wFirma exports (Kadry → Pracownicy, Umowy, Listy płac → Pozycje), `.xlsx` or `.csv`, ≤ 5 MB. `parse.ts` recognizes the kind by header names (order-free, diacritic-insensitive); payroll and contract exports share the `Tabela_*.xlsx` name.
  - `planner.ts` is pure: scope snapshot + rows → operations, summary, held rows. `HrImportService` loads the scope (`access.aggregateWhere`), applies the operations in one transaction and stores an `HrImport` row (`applied` | `needs_confirmation`). Admin only (`canCreate`).
  - Matching: employees by PESEL, then by a unique name among cards without PESEL; contract/payroll rows ("Surname Firstname") by a unique name. First import (no `externalSource = wfirma` card yet) creates unknown people; later imports hold them. Two or more matching cards are always held (unless the admin chose "create" for that name). Former (deleted) cards still match, so their old payroll is not held as unknown. PESEL must be 11 digits (a number cell gets its leading zero back); a bank account stored as a number is dropped. A payroll row whose non-board contract number is unknown is skipped before any card is created (import Umowy first). `POST /api/hr/imports/:id/confirm` / `confirm_hr_import` assigns, creates or skips held rows. Held rows (`pendingRows`) never store PESEL or bank account.
  - Contracts: number = `externalNumber`; types from `Rodzaj` (kontrakt menedżerski skipped); imported contracts get `pit2Filed: false`; a new number attaches to the single numberless active manual contract of that type. A payroll row with an unknown `OZ …` number creates a board contract for that month.
  - Payroll: `source = wfirma`, `externalList` = list number (unique key employee + contract + period + list; our records use ''). Tax and ZUS components stay null; totals `incomeTax`, `zusEmployeeTotal`, `zusEmployerTotal` are null when the column is missing ("not in the file") and a missing column never erases a known value. A wFirma row deletes our calculated record of that employee and month, and `savePayrollRecord` refuses a month that has a wFirma record (`hr_wfirma_record`). Imported records are read-only (delete, contract edits and terminate → 409 `hr_wfirma_record`), except paid marking and `pit2Filed`/`notes`. The paid mark is set by an import when `Pozostało` = 0, never cleared. Re-importing the same file writes nothing.
  - Year-to-date tax base for our calculator counts wFirma rows as gross minus the employee ZUS total (an estimate).
  - Entry points: `POST /api/hr/import`, `GET /api/hr/imports`, `POST /api/hr/imports/:id/confirm`, `GET /api/hr/employees/export/wfirma` (CSV with BOM in the 32-column wFirma format), the web chat attachment (HR import first, falls back to the statement upload on 422 `not_hr_file`), Telegram documents (`telegram-bot/document-handler.ts`, private chats), tools `list_hr_imports` / `confirm_hr_import`.
  - Logs carry counts only; files are parsed in memory and never stored.
- **Absence tracking** — `AbsenceType` enum covers vacation, sick leave, maternity, unpaid, other.

## Cross-references
- Talks to: `database` — `Employee`, `Contract`, `Payroll`, `Absence` Prisma models
- Used by: `ai-chat` tools (`hr.tools.ts`) for AI-assisted HR queries
- Used by: `services/year-result/salary-costs.sources.ts` (payroll totals by contract type for `get_salary_costs`)
- Used by: `api-backend` route `/api/hr/*`

## Where to look first
`packages/api/src/services/hr/payroll-calculator.ts` for payroll logic; `packages/api/src/services/hr/hr.service.ts` for CRUD operations on HR entities.
