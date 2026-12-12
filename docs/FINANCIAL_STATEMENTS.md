# Financial Statements (e-sprawozdanie XML)

The wFirma API has no endpoint for the income statement (RZiS), balance sheet (bilans), turnovers or year-end close. Users with full accounting upload the e-sprawozdanie finansowe XML (exported from wFirma or the e-Sprawozdania app); the AI then explains the year and compares years.

Design spec: `docs/superpowers/specs/2026-12-12-financial-statement-upload-design.md`.

## Supported variants

Only micro-entity statements (`JednostkaMikro`, in zloty or thousands) are supported for now. `JednostkaMala` and `JednostkaInna` are recognised but rejected with HTTP 422 `unsupported_format` and a dedicated message ("For now only micro-entity statements are supported."), until their line codes and metric mapping are confirmed with MF samples.

## Flow

1. Web chat: paperclip -> "Sprawozdanie finansowe (XML)" -> `POST /api/financial-statements/upload` (one file, max 5 MB, `.xml` with mimetype `text/xml`, `application/xml` or `application/octet-stream`; mimetype parameters such as `; charset=utf-8` are ignored; optional `locale` field `pl|en|ru` selects the language of error messages).
2. `statement-parser.ts` parses the file (no DTD/external entities; BOM and Windows line endings tolerated; plain and XAdES-signed XML), builds the line tree and key metrics. Amounts are normalized to zł (`unitMultiplier` 1 or 1000 applied at parse time). A missing key metric is `null`, never computed. The period (`OkresOd`/`OkresDo`) must be valid `YYYY-MM-DD` dates with from <= to, otherwise `missing_period`.
3. `FinancialStatementService` stores one row per scope + NIP + period (re-upload replaces) and returns a summary with warnings.
4. The AI reads stored statements through three read-only tools.

## Scope and permissions

Scope is the organization when the user has an active membership, otherwise the user (`resolveDataScope`). Statements of different companies (different NIP) live side by side. A re-upload or delete is allowed for the original uploader or an organization admin; otherwise `not_allowed`.

## REST API

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/financial-statements/upload` | Upload and parse |
| GET | `/api/financial-statements` | List summaries |
| GET | `/api/financial-statements/:id` | Summary + parsed tree |
| DELETE | `/api/financial-statements/:id` | Delete |

Error codes: `invalid_file`, `file_too_large`, `invalid_xml`, `unsupported_format`, `missing_period`, `not_allowed`, `not_found` (localized pl/en/ru).

## Warnings

Stored with each statement and shown to the AI in tool output:

| Code | Meaning |
|------|---------|
| `balance_mismatch` | Total assets differ from total liabilities and equity |
| `net_result_not_found` | Net result could not be located |
| `nip_mismatch` | Statement NIP differs from the company NIP in wFirma |
| `prior_year_mismatch` | Prior-year column differs from the separately uploaded statement of that year (details: `field`, `stored`, `reported`); checked in both upload orders |

## AI tools (`ai-chat/tools/financial-statement.tools.ts`)

No wFirma dependency; always available.

| Tool | Input | Output |
|------|-------|--------|
| `list_financial_statements` | - | Table of stored statements + warnings |
| `get_financial_statement` | `year`, `section?` (`rzis`/`bilans`/`all`), `nip?` | RZiS and/or bilans tables (top two levels, current / previous / change %) + warnings |
| `compare_financial_statements` | `years` (2-5), `nip?` | Key metrics per year + warnings |

When statements of several companies match and no `nip` is given, the tools list the companies and ask which one. Output is localized markdown (formatter: `ai-chat/formatters/financial-statement.formatter.ts`, strings under `financialStatements` in `i18n/locales/*.json`). Numbers use the shared Polish format (`formatNumber`, `pl-PL`: 5+ digit groups are space-separated, so `-1831,57` but `195 068,28`). A shared prompt line tells the model to use these tools for RZiS / bilans questions and to mention returned warnings.

## Privacy

Statement figures are not copied into AI memory. Raw XML stays in the `financial_statements` table; real user files are never committed (tests use anonymized fixtures).
