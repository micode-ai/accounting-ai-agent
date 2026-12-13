# Salary and board remuneration costs ("how much did I pay in salaries / under uchwała")

## Intent
The assistant answered "no salaries paid in 2026" from the empty in-app HR module, and invented "no payments under uchwała" without calling any tool, for an account whose uploaded interim RZiS shows salary costs. Salary questions must be answered from the user's real data with source and caveats, and the assistant must never claim "no payments" when nothing checked.

## Goals
- `get_salary_costs({ year?, kind: 'all' | 'board_resolution' })` picks the source: interim RZiS line B.III -> in-app HR payroll records -> wFirma KPiR salaries column -> none; for 'board_resolution' the HR module comes first (only it reports board remuneration separately).
- Board remuneration under uchwała (`PaymentType.board_resolution`) is reported separately only from the HR module; from RZiS it is explicitly "included in B.III, cannot be separated".
- HR payroll tools say they cover only payroll saved in this app; an empty result does not mean nothing was paid.
- Prompt rule: never state that no payments/records exist unless a tool checked the user's accounting data.

## Non-goals
- PIT-4R / payroll data from wFirma (no API). Dividends (not a cost).

## Approaches
- **A. Server-side chain tool, like `estimate_year_result` (picked)**: deterministic, labelled.
- B. Prompt-only routing to `get_current_result`: the model already mis-chose tools.

## Design
- `services/year-result/salary-costs.service.ts`: `SalaryCostsService.get(userId, year, kind)` over injected sources `{ hr(userId, year), rzisPayroll(userId, year), wfirmaConnected(userId), kpirSalaries(userId, year) }`; fail soft like YearResultService. HR level counts only when it has records (for `board_resolution`: records of that type). RZiS level needs a non-null B.III.
- HR totals: payroll records whose period starts with the year, employee owned by the user, grouped by contract `type`: gross (gross + bonuses), employer cost (`totalEmployerCost`), count.
- Tool text: source, confidence, caveats (B.III includes employer ZUS and board remuneration; as-of date; stale > 30 days flagged), hint to record board remuneration in the HR module as a board_resolution contract.
