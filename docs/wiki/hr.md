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
- **Payroll isolation** — `HRService` always filters by `userId`; no cross-user data access.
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
- **Scope of the data** — the module only knows payrolls saved in this app (there is no wFirma payroll API and no web UI yet; it is used through the chat). `get_payroll_records` says so on an empty result; salary totals come from `get_salary_costs` (interim RZiS line B.III first, see `docs/FINANCIAL_STATEMENTS.md`).
- **Absence tracking** — `AbsenceType` enum covers vacation, sick leave, maternity, unpaid, other.

## Cross-references
- Talks to: `database` — `Employee`, `Contract`, `Payroll`, `Absence` Prisma models
- Used by: `ai-chat` tools (`hr.tools.ts`) for AI-assisted HR queries
- Used by: `services/year-result/salary-costs.sources.ts` (payroll totals by contract type for `get_salary_costs`)
- Used by: `api-backend` route `/api/hr/*`

## Where to look first
`packages/api/src/services/hr/payroll-calculator.ts` for payroll logic; `packages/api/src/services/hr/hr.service.ts` for CRUD operations on HR entities.
