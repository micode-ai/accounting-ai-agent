# Financial Statements (e-sprawozdanie XML, interim RZiS XLSX)

The wFirma API has no endpoint for the income statement (RZiS), balance sheet (bilans), turnovers or year-end close. Users with full accounting upload the e-sprawozdanie finansowe XML (exported from wFirma or the e-Sprawozdania app); the AI then explains the year and compares years. They can also upload the interim RZiS exported from wFirma as XLSX, so the AI can tell the result so far this year (see below).

Design specs: `docs/superpowers/specs/2026-12-12-financial-statement-upload-design.md`, `docs/superpowers/specs/2026-12-12-interim-rzis-upload-design.md` (interim RZiS, see below).

## Supported variants

Only micro-entity statements (`JednostkaMikro`, in zloty or thousands) are supported for now. `JednostkaMala` and `JednostkaInna` are recognised but rejected with HTTP 422 `unsupported_format` and a dedicated message ("For now only micro-entity statements are supported."), until their line codes and metric mapping are confirmed with MF samples.

## Flow

1. Web chat: paperclip -> "Sprawozdanie / RZiS (XML, XLSX)" -> `POST /api/financial-statements/upload` (one file, max 5 MB; `.xml` with mimetype `text/xml`, `application/xml` or `application/octet-stream`, or `.xlsx` with mimetype `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` or `application/octet-stream` (interim RZiS, see below); mimetype parameters such as `; charset=utf-8` are ignored; optional `locale` field `pl|en|ru` selects the language of error messages).
2. `statement-parser.ts` parses the file (no DTD/external entities; BOM and Windows line endings tolerated; plain and XAdES-signed XML), builds the line tree and key metrics. Amounts are normalized to zł (`unitMultiplier` 1 or 1000 applied at parse time). A missing key metric is `null`, never computed. The period (`OkresOd`/`OkresDo`) must be valid `YYYY-MM-DD` dates with from <= to, otherwise `missing_period`.
3. `FinancialStatementService` stores one row per scope + NIP + period (re-upload replaces) and returns a summary with warnings.
4. The AI reads stored statements through four read-only tools.

## Scope and permissions

Scope is the organization when the user has an active membership, otherwise the user (`resolveDataScope`). Statements of different companies (different NIP) live side by side. A re-upload or delete is allowed for the original uploader or an organization admin; otherwise `not_allowed`.

## REST API

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/financial-statements/upload` | Upload and parse |
| GET | `/api/financial-statements` | List summaries |
| GET | `/api/financial-statements/:id` | Summary + parsed tree |
| DELETE | `/api/financial-statements/:id` | Delete |

Error codes: `invalid_file`, `file_too_large`, `invalid_xml`, `unsupported_format`, `missing_period`, `period_in_future` (interim RZiS ending after today, HTTP 422), `not_allowed`, `not_found` (localized pl/en/ru).

## Warnings

Stored with each statement and shown to the AI in tool output:

| Code | Meaning |
|------|---------|
| `balance_mismatch` | Total assets differ from total liabilities and equity |
| `net_result_not_found` | Net result could not be located |
| `nip_mismatch` | Statement NIP differs from the company NIP in wFirma |
| `result_mismatch` | Interim RZiS only: net result (F) differs from A - B + C - D - E by more than 1 zł |
| `prior_year_mismatch` | Prior-year column differs from the separately uploaded statement of that year (details: `field`, `stored`, `reported`); checked in both upload orders |

## AI tools (`ai-chat/tools/financial-statement.tools.ts`)

No wFirma dependency; always available.

| Tool | Input | Output |
|------|-------|--------|
| `list_financial_statements` | - | Table of stored statements + warnings |
| `get_financial_statement` | `year`, `section?` (`rzis`/`bilans`/`all`), `nip?` | RZiS and/or bilans tables (top two levels, current / previous / change %) + warnings |
| `compare_financial_statements` | `years` (2-5), `nip?` | Key metrics per year + warnings |
| `get_current_result` | `year?` (default current year), `nip?` | Year-to-date result from the newest interim RZiS (see below) |

`get_financial_statement` and `compare_financial_statements` read annual rows only; `list_financial_statements` also lists interim rows, labelled "RZiS śródroczny, stan na <date>" with no balance-sheet metrics.

When statements of several companies match and no `nip` is given, the tools list the companies and ask which one. Output is localized markdown (formatter: `ai-chat/formatters/financial-statement.formatter.ts`, strings under `financialStatements` in `i18n/locales/*.json`). Numbers use the shared Polish format (`formatNumber`, `pl-PL`: 5+ digit groups are space-separated, so `-1831,57` but `195 068,28`). A shared prompt line tells the model to use these tools for RZiS / bilans questions and to mention returned warnings.

## Interim RZiS (wFirma XLSX)

The wFirma API has no RZiS or payroll data, but the wFirma UI computes an interim RZiS for any period. Users export it about once a month and upload it in chat (same paperclip menu, "Sprawozdanie / RZiS (XML, XLSX)"), so the AI can answer "am I in profit or loss right now?" from what the accountant has actually posted, never from invoices.

Design spec: `docs/superpowers/specs/2026-12-12-interim-rzis-upload-design.md`.

### Export steps in wFirma

Start -> Sprawozdania -> Rachunek zysków i strat -> Dodaj RZiS -> Dla jednostki mikro, Rodzaj: Śródroczne, period from 1 January to today -> Zapisz -> select the saved RZiS -> Eksportuj -> upload the XLSX through the paperclip in chat. The same steps are shown to the user by the AI (`interimHowTo` in `i18n/locales/*.json`).

### Parsing and storage

- Before exceljs touches the file, `xlsx-guard.ts` (`assertSafeXlsx`, JSZip) rejects zip bombs with `unsupported_format`: at most 100 zip entries and 20 MB uncompressed in total, checked against the declared sizes and then against the bytes actually inflated (streamed, aborted as soon as the budget is exceeded). Input that is not a zip is `invalid_xml`.
- `interim-rzis-parser.ts` (exceljs) reads the first sheet only, at most 200 rows, file max 5 MB. The header must contain `od YYYY-MM-DD do YYYY-MM-DD` for the current period (otherwise `missing_period`); the previous-period column is optional. Rows are mapped by label prefix and order to the micro line codes `A, A_1, B, B_I..B_IV, C, C_1, D, D_1, E, F`. A file without `A.` and `F.` rows, or with a non-micro layout, is `unsupported_format`.
- `FinancialStatementService.uploadInterim` stores the row in `financial_statements` with `kind = interim` (enum `annual | interim`, default `annual`), `variant = mikro`, `revenue = A`, `netResult = F`, other metrics null. The XLSX is kept in `rawFile` (`rawXml` is null); both raw columns are write-only and never selected on reads.
- A period ending after today (Europe/Warsaw) is rejected with `period_in_future` (HTTP 422); the message asks the user to set the RZiS end date to today or earlier and export again.
- The file has no NIP: the company NIP from wFirma is used, or `nipKey = ''` when unavailable. Re-uploading the same scope and period replaces the row, including one stored earlier with `nipKey = ''`. When the NIP is unknown and exactly one same-period interim row exists in the scope (any NIP), that row is replaced and keeps its NIP. Replace/delete permissions are the same as for XML. No prior-year or NIP-mismatch checks run for interim rows.
- `list` and `getById` return `kind`.

### Year to date and freshness

Any interim period is stored, but `get_current_result` (via `getLatestInterim`) uses only rows whose `periodFrom` is 1 January of the requested year and takes the newest `periodTo` (ties: the most recently updated row). Other interim rows (e.g. a single month) show in the list but are never presented as year to date.

- `daysOld` = days from `periodTo` to today in Europe/Warsaw; `currentMonthCovered` = `periodTo` falls in the current Warsaw month.
- The answer always shows the as-of date and a caveat that documents not yet posted (typically the current month's payroll) are missing. When `daysOld` is more than 30, or nothing is uploaded, it also explains the export steps.
- Payroll estimate: when `periodTo` is not a month end, the formatter adds an estimate with `monthlyPayroll = B_III / fullMonths` (months before the `periodTo` month) and `estimated result = F - monthlyPayroll`, labelled as an estimate. No estimate when `periodTo` is a month end, `fullMonths < 1`, B_III is null/0, or F is null (F = 0 still gets an estimate).
- The prompt tells the AI to use `get_current_result` for "profit/loss now" questions and never to derive the result from invoices.

## Year result and salary costs

Two tools build on the interim RZiS and fall back to other sources when it is missing (`services/year-result/`):

- `estimate_year_result` — "how much did I earn this year": interim RZiS → wFirma KPiR → wFirma documents (net sales − booked expenses) → own data (KSeF invoices + AI Budget company-account expenses) → ask the user. "wFirma connected" means the user's own credentials. A RZiS older than 30 days is flagged. Scopes differ by source: the RZiS (and HR payroll) are read in the organization scope when the membership is active, while wFirma, KSeF and AI Budget are always the asking user's own connections. A company on full accounting has no KPiR: wFirma's error answer is remembered per year (cache), so the chain moves on to documents without a counted call or an "unavailable" note. A member's own payslips never stand in for the company's salary costs.
- `get_salary_costs` — salaries from line **B.III** (`Wynagrodzenia, ubezpieczenia społeczne i inne świadczenia`, incl. employer ZUS and board remuneration), then HR module payroll, then the KPiR salaries column. Board remuneration under uchwała (`kind: board_resolution`) is reported separately only from HR module records of that payment type; from the RZiS the answer says it is included in B.III and cannot be separated.

Design specs: `docs/superpowers/specs/2026-12-13-year-result-orchestrator-design.md`, `docs/superpowers/specs/2026-12-13-salary-costs-design.md`.

## Privacy

Statement figures are not copied into AI memory. Raw XML / XLSX stays in the `financial_statements` table; real user files are never committed (tests use anonymized fixtures).
