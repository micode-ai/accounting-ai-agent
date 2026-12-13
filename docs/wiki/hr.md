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
- **Scope of the data** — the module only knows payrolls saved in this app (there is no wFirma payroll API and no web UI yet; it is used through the chat). `get_payroll_records` says so on an empty result; salary totals come from `get_salary_costs` (interim RZiS line B.III first, see `docs/FINANCIAL_STATEMENTS.md`).
- **Absence tracking** — `AbsenceType` enum covers vacation, sick leave, maternity, unpaid, other.

## Cross-references
- Talks to: `database` — `Employee`, `Contract`, `Payroll`, `Absence` Prisma models
- Used by: `ai-chat` tools (`hr.tools.ts`) for AI-assisted HR queries
- Used by: `services/year-result/salary-costs.sources.ts` (payroll totals by contract type for `get_salary_costs`)
- Used by: `api-backend` route `/api/hr/*`

## Where to look first
`packages/api/src/services/hr/payroll-calculator.ts` for payroll logic; `packages/api/src/services/hr/hr.service.ts` for CRUD operations on HR entities.
