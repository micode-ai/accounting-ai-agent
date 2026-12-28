# Financial statement (e-sprawozdanie XML) upload — design

Date: 2026-12-12
Status: implemented (AIA-137, #183)

## Intent

The wFirma API has no endpoint for the income statement (RZiS), balance sheet,
account turnovers or year-end close (only `ledger_accountant_years` — id/symbol/dates —
and `ledger_operation_schemas`). Users with full accounting (pełna księgowość) still
want to understand **how their year closed**: net result, what drove it, how it
compares to the previous year, and to come back to those numbers later
("what was our margin in 2024?").

Every company keeping full books files an XML financial statement (e-sprawozdanie
finansowe) in the Ministry of Finance schema. The user can export that XML (from wFirma
or the e-Sprawozdania app) and upload it. We parse it, store it per company and year,
and expose it to the AI agent through tools.

## Goals

- Upload an e-sprawozdanie XML in the web chat; the AI immediately explains the year.
- Persist parsed statements per scope (organization / user) and fiscal year, so the AI
  can answer later questions and compare years without a re-upload.
- v1 supports only `JednostkaMikro` (in both "W złotych" and "W tysiącach" flavours); `JednostkaMala` and `JednostkaInna` are detected but rejected with `unsupported_format` until MF samples are confirmed. Original goal: all three MF entity variants (`JednostkaInna`, `JednostkaMala`,
  `JednostkaMikro`); RZiS in both the comparative (`RZiSPor`) and cost-of-sales
  (`RZiSKalk`) form.
- Accept plain XML and XAdES-signed XML (enveloped or enveloping signature).

## Non-goals

- Signature verification, ZIP archives, PDF/XLS reports.
- Telegram upload (later, if wanted).
- Version history of a statement (re-upload for the same year replaces it).
- Generating or filing a financial statement.
- Per-line SQL querying (statements are stored as JSON, see Approaches).
- Cash-flow statement / equity-changes deep analysis in v1 — parsed and stored if
  present, but the AI tools focus on RZiS + bilans.

## Anti-goals

- Presenting numbers we did not read from the file. If a key metric cannot be located,
  it is `null` and the AI says so — never estimated.
- Mixing with AI Budget private data or putting statement figures into AI memory
  (they're already persisted in their own table; no duplication).
- Leaking one organization's statements to another (scope checks on every read).
- Unsafe XML parsing (no external entities / DTD resolution).

## Constraints

- Backend: Express + Prisma + Zod; singletons via `*.instance.ts`; AI tools follow the
  `(tool as any)` pattern (typed `DynamicStructuredTool` OOMs tsc).
- XML parser already in deps: `xml2js` (sax-based, does not resolve external entities).
- Scope rule reused from reminders: active organization membership → organization
  scope, else user scope (`RemindersService.resolveScope` logic; extract to a shared
  helper rather than importing the reminders service).
- AI answers are localized (pl/en/ru); tool output is localized markdown.
- Branch from `origin/development`; PR needs an AIA tracker issue.

## Approaches considered

1. **Raw XML + parsed JSON tree + key-metric columns in one table** — *chosen.*
   One row per statement; fast listing; raw kept so the parser can be improved and
   statements re-parsed. No per-line SQL, which the AI does not need.
2. **One DB row per line item.** Flexible SQL across years, but hundreds of rows per
   statement, heavier migration and code; no benefit for an AI consumer.
3. **Store only raw XML, parse on each read.** Simplest storage, but every listing
   parses every file and parse errors surface mid-conversation instead of at upload.

## Design

### Data model (Prisma)

```prisma
enum FinancialStatementVariant { inna mala mikro }
enum RzisForm { porownawczy kalkulacyjny }

model FinancialStatement {
  id             String                    @id @default(uuid()) @db.Uuid
  scopeType      ReminderScopeType          // reuse user|organization enum
  scopeId        String                    @db.Uuid
  fiscalYear     Int                       // year of periodTo (lookup convenience, not unique)
  periodFrom     DateTime                  @db.Date
  periodTo       DateTime                  @db.Date
  variant        FinancialStatementVariant
  rzisForm       RzisForm?
  unitMultiplier Int                       // 1 (zł) or 1000 (tys. zł); stored amounts are always in zł
  schemaVersion  String?                   // from KodSprawozdania attributes
  companyName    String?
  nip            String?
  nipKey         String                    // normalized NIP (digits only), '' when absent — part of the unique key
  krs            String?
  // key metrics, current year (null when not found)
  revenue        Decimal?  @db.Decimal(18,2)
  operatingResult Decimal? @db.Decimal(18,2)
  grossResult    Decimal?  @db.Decimal(18,2)
  netResult      Decimal?  @db.Decimal(18,2)
  totalAssets    Decimal?  @db.Decimal(18,2)
  equity         Decimal?  @db.Decimal(18,2)
  parsed         Json      // normalized tree (below)
  rawXml         String    @db.Text
  fileName       String?   @db.VarChar(255)
  uploadedById   String    @db.Uuid
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  @@unique([scopeType, scopeId, nipKey, periodFrom, periodTo])
  @@index([scopeType, scopeId, fiscalYear])
  @@map("financial_statements")
}
```

Re-upload for the same scope + company (NIP) + period = upsert (replace). Statements
of different companies (different NIP) live side by side in one scope — e.g. after the
user switches wFirma company — and the AI distinguishes them by company name/NIP.
A non-calendar fiscal year (shortened, or a first year up to 23 months) is keyed by its
period, so it never collides with a regular year ending in the same calendar year.
*(User decision: NIP is part of the key.)*

### Parsed JSON shape

```ts
interface StatementLine {
  code: string;          // MF element path, e.g. "RZiSPor.A", "Aktywa_A_II"
  label: string;         // Polish label from our static dictionary (fallback: code)
  current: number | null;   // KwotaA, in zł
  previous: number | null;  // KwotaB, in zł
  children?: StatementLine[];
}
interface ParsedStatement {
  header: { periodFrom; periodTo; variant; rzisForm; unitMultiplier; schemaVersion;
            companyName; nip; krs };
  balanceSheet: { assets: StatementLine; liabilities: StatementLine } | null;
  incomeStatement: StatementLine | null;
  cashFlow?: StatementLine | null;
  equityChanges?: StatementLine | null;
  previousYearMetrics: KeyMetrics; // same metrics from KwotaB, for YoY without re-walking
  warnings: string[];      // e.g. "aktywa != pasywa", "net result not found"
}
```

### What real files look like (observed 2026-12-12, two wFirma exports)

wFirma: Start → Sprawozdania → e-Sprawozdanie finansowe → open statement → "Pobierz XML"
(`/declaration_headers/xml/:id`). Exports are **unsigned**. Two format generations exist
and both must be supported:

| | Old MF schema (FY ≤ 2024) | New CRD schema (FY 2025+) |
|---|---|---|
| Root | `JednostkaMikro` (ns `www.mf.gov.pl/schematy/SF/...JednostkaMikroWZlotych`) | `Dokument` (ns `crd.gov.pl/wzor/2025/08/12/13821/`) → `TrescDokumentu` → `JednostkaMikro` |
| Version | `KodSprawozdania kodSystemowy="SFJMIZ (1)" wersjaSchemy="1-3"` | `kodSystemowy="SFJMIZ (2)" wersjaSchemy="1-0E"` |
| Balance sheet | `BilansJednostkaMikro` → `Aktywa`, `Aktywa_A`, `Aktywa_B_1`…; `Pasywa`, `Pasywa_A_1`… | same element names |
| Income stmt | `RZiSJednostkaMikro` → `A`, `A_1`, `B`, `B_I`…`B_IV`, `C`, `C_1`, `D`, `D_1`, `E`, `F` | same |
| Amounts | `KwotaA` (current), `KwotaB` (previous) | same |

Consequences for the parser:
- Detect by **local names** (namespace prefixes vary: `ns1/ns2` vs `dtsf/jmi`), unwrap
  `Dokument/TrescDokumentu` when present.
- Section element names are variant-suffixed (`BilansJednostkaMikro`,
  `RZiSJednostkaMikro`); Inna/Mała use their own (`Bilans`, `RZiSPor`/`RZiSKalk` — to be
  confirmed with MF samples). Mikro has a single RZiS form (A–F), so `rzisForm = null`.
- Mikro key metrics: revenue = `RZiS.A`, net result = `RZiS.F`, total assets = `Aktywa`,
  equity = `Pasywa_A`. Operating/gross result do not exist in Mikro → `null` (never
  computed).
- Files embed attachments as base64 (`Plik/Zawartosc`, e.g. `dodinfo.pdf`). Drop them
  from `parsed` (keep only `Plik/Nazwa`); raw XML keeps them.
- First fiscal year can be shortened (observed 2024-05-29 – 2024-12-31) — confirms keying
  by period.

**Prior-year consistency check** (new, from real data): the 2025 statement's previous-year
column shows net result 11 188,46 and equity 16 188,46, while the stored 2024 statement
says 12 114,30 and 17 114,30 (difference 925,84 in both). On upload, if a statement for the
previous period of the same NIP is stored, compare its `KwotaA` key metrics with the new
file's `KwotaB`; on a difference add warning `prior_year_mismatch` with both values, and
the AI mentions it (restatement or error — we do not judge).

### Parser (`services/financial-statements/statement-parser.ts`, pure)

- Input: XML string (≤ 5 MB). Strip BOM; parse with `xml2js` (`explicitArray: false`,
  namespace prefixes stripped via `tagNameProcessors: [stripPrefix]`).
- Unwrap signature: if root is `Signature` (enveloping XAdES), find the statement inside
  `Object`; if the statement root has a `Signature` child (enveloped), ignore it.
- Detect variant from root name (`JednostkaInna*`, `JednostkaMala*`, `JednostkaMikro*`);
  `*WTysiacach` → `unitMultiplier = 1000`. Unknown root → `unsupported_format` error.
- Walk `Bilans` (`Aktywa`, `Pasywa`) and `RZiS` → `RZiSPor` | `RZiSKalk` recursively;
  every node with `KwotaA`/`KwotaB` becomes a `StatementLine`.
- Key metrics come from a per-variant/per-form mapping table of element codes
  (revenue, operating, gross, net result; total assets; equity). The exact codes per
  variant are confirmed against real sample files (see Fixtures).
- Sanity check: total assets == total liabilities+equity (current and previous) →
  otherwise a warning, not an error.
- Errors (thrown as typed codes): `invalid_xml`, `unsupported_format`,
  `missing_period`. Warnings are stored, not thrown.

### Service (`FinancialStatementService` + `financial-statement.instance.ts`)

- `upload(userId, xml, fileName)` → parse → resolve scope → upsert → returns summary
  (year, variant, key metrics, warnings, `replaced: boolean`).
- NIP check: if the user has wFirma connected and the company NIP is known and differs
  from the statement NIP → add warning `nip_mismatch` (do not block; the statement is
  stored under its own NIP).
- `list(userId)`, `get(userId, year, nip?)`, `compare(userId, years[], nip?)` — all
  scope-filtered. `get` by year returns every statement whose period ends in that year
  (normally one); when several companies match and no NIP is given, the tool lists them.
- Access *(user decision)*: every active org member can read; **replace (re-upload over
  an existing row) and delete** are allowed only to the original uploader or an org admin
  (otherwise 403 `not_allowed`). Pending members fall back to user scope (same rule as
  reminders).

### API (`routes/financial-statement.routes.ts`, mounted `/api/financial-statements`)

- `POST /upload` — multer memory storage, 5 MB, one file, accepts `.xml`
  (`text/xml`, `application/xml`, or `application/octet-stream` with `.xml` name);
  body `locale?`. Saves the statement and returns the summary; it does **not** write to
  any conversation *(my call — avoids two consecutive user messages)*. The web client
  then sends one ordinary chat message, which runs the normal AI turn (below).
- `GET /` list, `GET /:id` details, `DELETE /:id`. Zod-validated; rate-limited like
  OCR. Localized error JSON (`invalid_file`, `file_too_large`, `invalid_xml`,
  `unsupported_format`).

### AI tools (`ai-chat/tools/financial-statement.tools.ts`, no wFirma dependency)

- `list_financial_statements` — years on file with key metrics.
- `get_financial_statement` — `{ year, section?: 'rzis'|'bilans'|'all' }` → localized
  markdown tables (current vs previous, change %).
- `compare_financial_statements` — `{ years: number[] }` → key metrics side by side.
- Formatter `formatters/financial-statement.formatter.ts` (pl/en/ru). System prompt gets
  one line: statements may be uploaded; use these tools for RZiS/bilans questions; wFirma
  API cannot provide them. Tool count note in CLAUDE.md updated.

### Web

- `ChatInput`: the existing attach button opens a small menu — "Zdjęcie paragonu" /
  "Sprawozdanie finansowe (XML)"; the latter uses a second hidden input
  `accept=".xml,text/xml,application/xml"`.
- Tools are read-only and registered for every channel (web and Telegram); upload is
  web-only; no subscription gating *(my call)*.
- On success the client sends an ordinary chat message on the user's behalf, localized,
  e.g. PL: "Wgrałem sprawozdanie finansowe za 2025. Wyjaśnij, jak zamknął się rok."
  — so the explanation runs through the normal AI stream and tools.
- Errors shown as a toast with the localized message. i18n keys in en/pl/ru.

### Fixtures and tests

- Supported MF schema versions: current ones (1-2 and newer); older → `unsupported_format`
  *(my call)*.
- Real files available: user's own 2024 (old schema) and 2025 (new schema) Mikro
  exports, kept outside the repo. Committed fixtures are anonymized copies (name, NIP,
  KRS, address, free-text policies, embedded PDF replaced; amounts may stay).
  Still needed from MF published samples: at least one each of Inna/Mała/Mikro, one RZiSKalk, one
  "W tysiącach", one XAdES-signed. Source: MF published sample files / anonymized user
  exports. Parser unit tests on all fixtures (variant, period, key metrics, balance
  check). Service tests for scope isolation and upsert. Route tests for file
  validation and conversation auth. Formatter tests per locale.

### Docs

- `docs/FINANCIAL_STATEMENTS.md` (feature doc), CLAUDE.md Key Services + tool count,
  `docs/AI_AGENTS.md` tool table.

## Left to the builder

- Exact element codes for key metrics per variant (from fixtures).
- Polish label dictionary for line codes (start with top two levels; deeper levels
  fall back to code).
- Whether to also add a tiny "Sprawozdania" list in settings — not required for v1.
