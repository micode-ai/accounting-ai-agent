# Interim RZiS upload (wFirma XLSX) - design

Status: draft, awaiting approval
Builds on: `2026-12-12-financial-statement-upload-design.md` (AIA-137, PR #184)

## Intent

The owner wants to ask the AI in the app "am I in profit or loss right now?" and get the year-to-date
result based on what the accountant has actually posted, not on an estimate from invoices.

The wFirma API exposes no RZiS and no payroll data (Kadry is not available over the API, see #96).
For this company, payroll and ZUS make up about 95% of costs, so an invoices-minus-expenses estimate
would show a large, false profit. The wFirma UI, however, computes an interim RZiS for any period
(Start -> Sprawozdania -> Rachunek zysków i strat -> Dodaj RZiS -> Śródroczne) and exports it as XLSX
(Eksportuj). The user agreed to create and upload that XLSX about once a month (decision made in chat).

## Goals

- Upload a wFirma interim RZiS XLSX in chat, via the same paperclip menu as the e-sprawozdanie XML.
- Store it per scope (organization/user) and period, next to the annual statements.
- Let the AI answer "profit or loss year to date" from the latest uploaded interim RZiS: the result
  and its main lines, the same period last year, and the date it is valid for.
- Make the AI warn that documents not posted yet are missing (typically the current month's payroll),
  and that the figure is old when the newest upload is more than 30 days old. The AI should then
  briefly explain how to export a fresh one.

## Non-goals

- No estimate from wFirma invoices or expenses, and no forecast of the year end.
- No automatic download from wFirma (there is no API for it; browser scraping is out of scope).
- No bilans XLSX. No mała or inna RZiS variants (rejected, same as the XML upload).
- No UI page; everything happens in chat.

## Anti-goals

- Presenting a number without its as-of date, or as if it were final.
- Mixing interim statements into annual comparisons (`compare_financial_statements`), or treating an
  interim period as a full year.

## The file (sample: wFirma export, 2026-12-12)

One sheet, three columns. Header row:
`Grupa | Okres bieżący (od 2026-01-01 do 2026-12-12) | Okres poprzedni (od 2025-01-01 do 2025-12-12)`.
The rows are the micro RZiS lines, identified by their label prefix:
`A.`, `- zmiana stanu produktów` (A_1), `B.`, `I. Amortyzacja`, `II. Zużycie materiałów i energii`,
`III. Wynagrodzenia...`, `IV. Pozostałe koszty`, `C.`, `- aktualizacja wartości aktywów` (C_1, after C),
`D.`, `- aktualizacja wartości aktywów` (D_1, after D), `E. Podatek dochodowy`,
`F. Zysk/strata netto (A-B+C-D-E)`. Amounts are numeric cells in zł (floats such as `100000.5`; zero is `0.0`), not text. There are no
blank or section rows between the header and F. Labels are indented with leading spaces. The two
`- aktualizacja wartości aktywów` rows are told apart only by position: right after C means C_1,
right after D means D_1. The file contains no NIP and no company name. Build the fixtures in tests
with exceljs, using this layout and round amounts; do not commit the real file.

## Approaches considered

1. **Upload of the wFirma interim RZiS XLSX (chosen).** It is exact, because it is computed from
   postings including payroll. It costs the user a few clicks a month.
2. Estimate from wFirma invoices and expenses, with payroll averaged from the last statement.
   It is automatic but wrong for this company: payroll is invisible over the API, and staff changes or
   bonuses would be missed. Rejected by the user.
3. A hybrid: the latest RZiS plus an invoice-based delta since its date. Deferred. It could be added
   later on top of approach 1.

## Design

**Parser** (`services/financial-statements/interim-rzis-parser.ts`):
- Read the XLSX with `exceljs` (new API dependency; SheetJS `xlsx` is avoided because of its known
  advisories).
- Find the header cell matching `od YYYY-MM-DD do YYYY-MM-DD` in the current and previous columns.
  The current period is required (otherwise `missing_period`); the previous one is optional.
- Map rows to the same line codes as the XML mikro parser (`A, A_1, B, B_I..B_IV, C, C_1, D, D_1, E, F`)
  by label prefix and order, and reuse `statement-labels.ts`.
- Reject a file that has no `A.` and `F.` rows, or that has the porównawczy/kalkulacyjny lines of
  the mała/inna variants: `unsupported_format`.
- Limits: 5 MB file size, first sheet only, at most 200 rows.

**Storage:**
- Reuse the `FinancialStatement` table, with a new enum column
  `kind FinancialStatementKind @default(annual)` with values `annual | interim`.
- Make `rawXml` nullable and add `rawFile Bytes?` for the XLSX.
- Interim rows have `variant = mikro`, `revenue = A`, `netResult = F`, and null bilans metrics.
- `parsed` keeps the line tree for both periods.
- NIP: the company NIP from wFirma (`getCompanyNip`, already in the instance). When that is
  unavailable, `nip = null` and `nipKey = ''`.
- Same unique key; uploading the same period again replaces the row. Same permissions as the XML
  upload (only the uploader or an org admin can replace or delete).
- Warning `result_mismatch` when F differs from A - B + C - D - E by more than 1 zł.
- No prior-year check against annual statements: interim periods differ from full years.

**API:** the same `POST /api/financial-statements/upload` accepts `.xlsx` (mimetype
`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` or `application/octet-stream`)
in addition to `.xml`. `list` and `getById` return `kind`. Annual reads (`getByYear`, `compare`)
filter to `kind = annual`.

**AI:**
- New read-only tool `get_current_result`. It returns the newest interim statement of the current
  fiscal year (or a given year) with:
  - the as-of date (`periodTo`), the main lines, and the previous-period column;
  - `daysOld`;
  - `currentMonthCovered` (whether `periodTo` falls in the current month).
- The formatter always shows the as-of date and adds the unposted-documents caveat. When `daysOld`
  is more than 30, or nothing has been uploaded, it explains the export steps.
- The prompt fragment tells the AI to use this tool for "profit/loss now" questions and never to
  derive the result from invoices.
- pl/en/ru strings.

**Web:**
- The attach menu item becomes "Sprawozdanie / RZiS (XML, XLSX)" with
  `accept=".xml,.xlsx,..."`.
- The auto message after upload says whether an annual statement or an interim RZiS was added.

## Payroll estimate (added after approval, user decision 2026-12-12)

Payroll is usually booked once a month, so an interim RZiS ending mid-month shows a large,
temporary profit (for example, a mid-December snapshot looks profitable until the December payroll is booked).
`get_current_result` therefore adds an estimate:

- `fullMonths` is the number of calendar months from January up to `periodTo` that have ended:
  - if `periodTo` is the last day of its month, that month counts;
  - otherwise only the months before it count.
- `monthlyPayroll = B_III.current / fullMonths`. The estimate is skipped when `fullMonths < 1` or
  B_III is null or 0.
- When `periodTo` is not a month end, the estimated result with the current month's payroll is
  `F.current - monthlyPayroll`. It is labelled as an estimate: "payroll for <month> is probably not
  posted yet; with an average month of ~X zł the result would be about Y zł".
- When `periodTo` is a month end, no adjustment is made; only the usual caveat is shown.
- Other costs are not estimated: they are small and irregular.

Assumption: payroll for every month that has ended is already booked. If it is not, the estimate is
too optimistic. The caveat says the figure is an estimate.

## Calls made after the builder check (assistant's calls, open to correction)

- **Year to date.** Any interim period is accepted and stored. `get_current_result` uses only rows
  where `periodFrom` is 1 January of the `periodTo` year (the fiscal year is the calendar year here)
  and picks the newest `periodTo`. Other interim rows, such as a single month, still show in the list
  but are never presented as year to date.
- **NIP.** Interim rows take the company NIP from wFirma, or `nipKey = ''` when it is unavailable.
  `get_current_result` ignores NIP unless a `nip` argument is passed. Before the insert, an upload
  replaces an existing interim row with the same scope and period whose `nipKey` is the same or `''`.
  When the company NIP is unknown and exactly one interim row of the scope has the same period (any
  `nipKey`), that row is replaced and keeps its NIP.
- **Future period.** An interim upload whose `periodTo` is after today in Europe/Warsaw is rejected
  (`period_in_future`, 422): the user sets the RZiS end date to today or earlier and exports again.
- **Existing tools.** `list_financial_statements` shows interim rows with a "RZiS śródroczny,
  stan na <date>" label and no balance-sheet metrics. `get_financial_statement` (by year) and
  `compare_financial_statements` use annual rows only. The prior-year and NIP-mismatch checks do not
  run for interim rows: the file has no NIP, and the periods are not years.
- **Freshness.** `daysOld` is counted from `periodTo` to today in Europe/Warsaw.
  `currentMonthCovered` is true when `periodTo` falls in the current Warsaw month.
- **rawFile.** Write-only, kept for audit, never selected on reads (same as `rawXml`). It is removed
  with its row on replace or delete.

## Left to the builder

The exact exceljs reading code, the Prisma migration name, test fixtures (an anonymized copy of the
sample is fine: it has no company identifiers, but use round test amounts anyway), and the i18n wording.
