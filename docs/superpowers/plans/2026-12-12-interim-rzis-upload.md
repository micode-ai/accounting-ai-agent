# Interim RZiS Upload (wFirma XLSX) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users upload a wFirma interim RZiS XLSX in chat, and the AI answers "am I in profit or loss right now?" from the newest year-to-date upload. The answer always carries its as-of date and the caveat about unposted documents.

**Architecture:** This extends the existing financial-statements feature (PR #184).
- A new parser `interim-rzis-parser.ts` produces the same `ParsedStatement` shape as the XML parser.
- `FinancialStatement` gets `kind` (annual | interim) and `rawFile`; `rawXml` becomes nullable.
- The upload route dispatches on file extension.
- A new read-only AI tool `get_current_result` reads the newest year-to-date interim row.
- The web attach menu accepts `.xlsx`.

**Tech Stack:** Express, Prisma/PostgreSQL, exceljs (new), LangChain tools, Next.js 15, Jest.

**Spec:** `docs/superpowers/specs/2026-12-12-interim-rzis-upload-design.md`

## Global Constraints

- Branch `feature/interim-rzis` (from `origin/development`). Commit messages in English, with no Co-Authored-By or "Generated with" lines (a repo hook rejects them).
- Never commit the real wFirma export. Build XLSX fixtures in tests with exceljs, using round amounts.
- Never stage the user's untracked files (`Group 45.svg`, `bash.exe.stackdump`, `docs/KSEF_GUIDE_RU.md`, `docs/marketing/`, `packages/api/scripts/verify-receipt-sql.ts`, `packages/web/tsconfig.tsbuildinfo`).
- LangChain tools use the `(tool as any)(fn, {name, description, schema})` pattern. A typed `DynamicStructuredTool` makes tsc run out of memory.
- Line codes are the same as the XML mikro parser: `A, A_1, B, B_I, B_II, B_III, B_IV, C, C_1, D, D_1, E, F`. Labels come from `statement-labels.ts`.
- Interim row metrics: `revenue = A` and `netResult = F`. `operatingResult`, `grossResult`, `totalAssets` and `equity` are `null`.
- File limits: 5 MB, first sheet only, at most 200 rows.
- XLSX mimetypes accepted: `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `application/octet-stream`.
- Year to date means `periodFrom` = 1 January of the `periodTo` year. `daysOld` and `currentMonthCovered` are computed in Europe/Warsaw. The staleness threshold is 30 days.
- The AI never derives the profit or loss from invoices. Every interim answer shows the as-of date and the unposted-documents caveat.
- `rawXml` and `rawFile` are never selected on read paths.
- User-facing strings go in pl/en/ru (API `financialStatements` i18n and web `locales/*.json`).

## Review Focus

1. **A wFirma XLSX where a value cell is empty, or holds a formula result object, instead of a number.** The line should become `null` rather than crash or turn into `NaN`. Test in Task 1.
2. **An XLSX of the mała or inna variant** (it has lines such as `B. Koszty działalności operacyjnej` with sub-items `V.`–`VIII.`, or `G.`/`H.` rows). It must be rejected with `unsupported_format`, not stored as partial mikro data. Test in Task 1.
3. **A random .xlsx or a renamed .xml.** It must give `invalid_xml`-family 422 errors and never a 500. Test in Task 1 (parser) and Task 2 (route: add `xlsx extension with garbage bytes -> 422 invalid_xml`).
4. **Uploading the same period twice, first with the company NIP unavailable and then available.** The second upload must replace the first instead of creating a duplicate. Test in Task 2.
5. **A single-month interim upload (e.g. 2026-11-01..2026-11-30) newer than the YTD one.** `get_current_result` must still return the YTD row. Test in Task 2 (`getLatestInterim` filters `periodFrom` to 1 January).

---

### Task 1: Interim RZiS XLSX parser

**Files:**
- Modify: `packages/api/package.json` (add `exceljs` dependency, current major)
- Create: `packages/api/src/services/financial-statements/interim-rzis-parser.ts`
- Create: `packages/api/src/services/financial-statements/__tests__/xlsx-fixture.ts` (test helper that builds the XLSX buffer)
- Test: `packages/api/src/services/financial-statements/__tests__/interim-rzis-parser.test.ts`

**Interfaces:**
- Consumes: `ParsedStatement`, `StatementLine`, `StatementParseError` from `statement.types.ts`; labels from `statement-labels.ts`.
- Produces:
  - `parseInterimRzis(buffer: Buffer): Promise<ParsedStatement>`.
  - `header.variant = 'mikro'`, `rzisForm = null`, `unitMultiplier = 1`, `schemaVersion = 'wfirma-xlsx'`, `companyName = null`, `nip = null`, `krs = null`.
  - `balanceSheet = null`; `incomeStatement` is the line tree (root code `RZiS`, children A..F, with A_1 under A, B_I..B_IV under B, C_1 under C, D_1 under D).
  - `metrics`: `{revenue: A.current, netResult: F.current, others null}`; `previousYearMetrics` is the same from the previous column.
  - `attachments = []`. `warnings` may contain `'result_mismatch'`.
  - When the previous column is missing, `header.previousPeriod` is null; otherwise it is `{from, to}`. Add the optional field `previousPeriod?: {from: string; to: string} | null` to `StatementHeader`.
- Fixture helper: `buildInterimXlsx(opts?: { current?: [string,string]; previous?: [string,string] | null; rows?: Array<[string, number | null]> }): Promise<Buffer>`. Its default rows mirror the spec layout (header cells `Okres bieżący (od 2026-01-01 do 2026-12-12)` and `Okres poprzedni (od 2025-01-01 do 2025-12-12)`, labels indented exactly as in the spec) with round amounts: A 100000, A_1 0, B 80000, B_I 0, B_II 5000, B_III 70000, B_IV 5000, C 100, C_1 0, D 300, D_1 0, E 1000, F 18800. The previous column holds the same values halved.

- [ ] **Step 1: Write the failing tests** in `interim-rzis-parser.test.ts`:
  - `parses the default wFirma layout`: periodFrom `2026-01-01`, periodTo `2026-12-12`, `previousPeriod` `{from:'2025-01-01',to:'2025-12-12'}`, `metrics.revenue === 100000`, `metrics.netResult === 18800`, `previousYearMetrics.netResult === 9400`, `metrics.totalAssets === null`, `warnings` empty.
  - `tells C_1 and D_1 apart by position`: give C_1 = 11 and D_1 = 22 and expect them in that order under C and under D.
  - `strips label indentation`: a row labelled `'  III. Wynagrodzenia, ubezpieczenia społeczne i inne świadczenia'` maps to `B_III`.
  - `warns result_mismatch when F differs from A-B+C-D-E by more than 1 zł`: F = 18802 gives `warnings` containing `'result_mismatch'`; F = 18800.5 gives no warning.
  - `empty or non-numeric value cell becomes null`: A_1 empty gives `current === null`; numeric strings like `'1 234,56'` parse to 1234.56; a formula cell `{formula, result: 5}` reads 5.
  - `previous column optional`: the header has only two columns, so `previousPeriod` is null and `previousYearMetrics.netResult` is null.
  - `missing current period header -> missing_period`.
  - `no A. or F. row -> unsupported_format`.
  - `mała/inna layout -> unsupported_format`: rows include `'V. Podatki i opłaty'` or `'G. Przychody finansowe'`.
  - `not an xlsx (random bytes, or XML text) -> invalid_xml`.
  - `more than 200 rows -> unsupported_format`.

- [ ] **Step 2: Run it to make sure it fails**
  Run: `cd packages/api && npx jest src/services/financial-statements/__tests__/interim-rzis-parser.test.ts`
  Expected: FAIL (module not found).

- [ ] **Step 3: Implement `parseInterimRzis`.**
  - Use exceljs `workbook.xlsx.load(buffer)` on the first worksheet. Map any load failure to `StatementParseError('invalid_xml')`.
  - Find the period headers with `/od (\d{4}-\d{2}-\d{2}) do (\d{4}-\d{2}-\d{2})/` in row 1, columns 2 and 3, and validate dates the same way the XML parser does (real date, from ≤ to).
  - Match labels after `trim()`, by prefix: `A.`, `B.`, `I.`, `II.`, `III.`, `IV.`, `C.`, `D.`, `E.`, `F.`. A `-` row becomes the child of the last top-level letter (A → A_1, C → C_1, D → D_1). Roman numerals are children of B.
  - Anything that matches `^(V|VI|VII|VIII)\.` or `^[G-L]\.` means unsupported_format.
  - Cell value to number: accept `number`; accept `string` after removing spaces and NBSP and replacing `,` with `.`; accept a `{result}` object. Otherwise use `null`.

- [ ] **Step 4: Run the tests and make sure they pass** (same command; also `npx tsc --noEmit -p .` must stay clean).

- [ ] **Step 5: Commit**
```bash
git add packages/api/package.json package-lock.json packages/api/src/services/financial-statements/interim-rzis-parser.ts packages/api/src/services/financial-statements/statement.types.ts packages/api/src/services/financial-statements/__tests__/interim-rzis-parser.test.ts packages/api/src/services/financial-statements/__tests__/xlsx-fixture.ts
git commit -m "feat(api): parse wFirma interim RZiS XLSX export"
```

### Task 2: Storage, service and upload route for interim statements

**Files:**
- Modify: `packages/api/prisma/schema.prisma`
- Create: `packages/api/prisma/migrations/20261212100000_financial_statement_kind/migration.sql`
- Modify: `packages/api/src/services/financial-statements/financial-statement.service.ts`
- Modify: `packages/api/src/routes/financial-statement.routes.ts`
- Modify: API i18n `financialStatements` in pl/en/ru (`invalidFile` text now mentions XML or XLSX)
- Test: `packages/api/src/services/financial-statements/__tests__/financial-statement.service.test.ts`, `packages/api/src/routes/__tests__/financial-statement.routes.test.ts`

**Interfaces:**
- Consumes: `parseInterimRzis` (Task 1).
- Produces:
  - Prisma: `enum FinancialStatementKind { annual interim }`. On `FinancialStatement`, add `kind FinancialStatementKind @default(annual)` and `rawFile Bytes?`, and change `rawXml String? @db.Text`. The unique key is unchanged.
  - `StatementSummary` gains `kind: 'annual' | 'interim'`.
  - `StatementWarningCode` gains `'result_mismatch'`.
  - `FinancialStatementService.uploadInterim(userId: string, file: Buffer, fileName: string | null): Promise<StatementSummary>`.
  - `getByYear` and `compare` add `kind: 'annual'` to their `where`. `list` and `getById` return both kinds.
  - `getLatestInterim(userId: string, year: number, nip?: string): Promise<(StatementSummary & { parsed: ParsedStatement }) | null>` returns the newest `periodTo` among `kind='interim'` rows of the scope where `fiscalYear = year` and `periodFrom = {year}-01-01`, filtered by `nipKey` only when `nip` is given.
  - Route: `POST /upload` accepts `.xml` (existing rule) or `.xlsx` (the Global Constraints mimetypes). `.xlsx` goes to `uploadInterim(userId, req.file.buffer, name)`.

- [ ] **Step 1: Write the failing tests**
  - Service:
    - `uploadInterim stores kind interim with company NIP`: `getCompanyNip` gives `'1234563218'`, so the stored data has `kind:'interim'`, `nipKey:'1234563218'`, `rawFile` set, `rawXml` null, `revenue` 100000, `netResult` 18800, `totalAssets` null, `fiscalYear` 2026.
    - `uploadInterim without company NIP uses empty nipKey`.
    - `uploadInterim replaces a same-period row stored with empty nipKey once the NIP is known`: an existing interim row with nipKey `''` and the same period means `updateMany` is called on it and no create happens. Its `nipKey`/`nip` are updated to the known NIP.
    - `uploadInterim enforces uploader-or-admin on replace`: another user's row gives `not_allowed`.
    - `uploadInterim skips prior-year and nip_mismatch checks`.
    - `getByYear and compare filter kind annual`: assert the `where` contains `kind: 'annual'`.
    - `getLatestInterim picks newest YTD row`: the query `where` includes `kind:'interim'`, `fiscalYear:2026`, `periodFrom: 2026-01-01`, with `orderBy periodTo desc`, `take 1`.
    - `STATEMENT_SELECT never includes rawXml or rawFile`.
  - Route:
    - `accepts .xlsx with spreadsheet mimetype and calls uploadInterim`.
    - `rejects .xlsx with image/png mimetype -> 400 invalid_file`.
    - `interim parse error unsupported_format -> 422 localized`.
    - `xlsx extension with garbage bytes -> 422 invalid_xml`.
    - The existing XML tests stay green.

- [ ] **Step 2: Run them to make sure they fail**
  Run: `cd packages/api && npx jest src/services/financial-statements src/routes/__tests__/financial-statement.routes.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement.**
  - Schema and migration: `CREATE TYPE "FinancialStatementKind" AS ENUM ('annual','interim')`, add the columns, and `ALTER COLUMN "rawXml" DROP NOT NULL`. Then run `npm run prisma:generate`.
  - `uploadInterim` reuses the existing upload's permission, replace and P2002 logic. Extract a private `store(...)` helper shared by `upload` and `uploadInterim` rather than duplicating it.
  - For interim, look up the existing row with the same scope and period, `kind='interim'` and `nipKey IN (companyNip, '')`, before creating.
  - Map the `result_mismatch` parser warning to a `StatementWarning`.

- [ ] **Step 4: Run the tests and make sure they pass** (same command, plus `npx tsc --noEmit -p .`).

- [ ] **Step 5: Commit**
```bash
git add packages/api/prisma packages/api/src/services/financial-statements packages/api/src/routes/financial-statement.routes.ts packages/api/src/routes/__tests__/financial-statement.routes.test.ts packages/api/src/i18n
git commit -m "feat(api): store interim RZiS uploads (kind interim, XLSX route)"
```

### Task 3: AI tool `get_current_result` and interim formatting

**Files:**
- Modify: `packages/api/src/services/ai-chat/tools/financial-statement.tools.ts`
- Modify: `packages/api/src/services/ai-chat/formatters/financial-statement.formatter.ts`
- Modify: `packages/api/src/services/ai-chat/prompt-fragments.ts` (line 108)
- Modify: API i18n `financialStatements` pl/en/ru (new keys below)
- Test: `packages/api/src/services/ai-chat/__tests__/financial-statement.tools.test.ts` and the formatter tests next to it

**Interfaces:**
- Consumes: `getLatestInterim`, `StatementSummary.kind` (Task 2).
- Produces:
  - Tool name `get_current_result`, appended to `FINANCIAL_STATEMENT_TOOL_NAMES`. Schema: `{ year?: number | null (2000..2100), nip?: string | null }`. The default year is the current Warsaw year.
  - `formatInterimResult(s: StatementSummary & {parsed: ParsedStatement}, ctx: {daysOld: number; currentMonthCovered: boolean}, locale: Locale): string`.
  - Pure helper `interimFreshness(periodTo: string, now: Date): {daysOld: number; currentMonthCovered: boolean}`, computed in Europe/Warsaw.
  - Pure helper `payrollEstimate(periodTo: string, payrollYtd: number | null, netResult: number | null): {fullMonths: number; monthlyPayroll: number; month: number; estimatedResult: number} | null`, following the spec section "Payroll estimate". It returns null when `periodTo` is a month end, when `fullMonths < 1`, or when payroll or the net result is null or 0. `month` is the 1-12 month of `periodTo`. `formatInterimResult` takes it as `ctx.payroll`.
  - The tools factory `service` Pick adds `'getLatestInterim'`.
  - New i18n keys: `interimTitle` ("Wynik od początku roku, stan na {date}"), `interimCaveat` (results only include posted documents; the current month's payroll and invoices may be missing), `interimStale` ("Dane mają {days} dni"), `interimHowTo` (the steps: wFirma -> Start -> Sprawozdania -> Rachunek zysków i strat -> Dodaj RZiS -> Dla jednostki mikro, Rodzaj Śródroczne, period from 1 January to today -> Zapisz -> select it -> Eksportuj -> upload the XLSX via the paperclip), `interimNone` (no interim RZiS uploaded for {year}), `interimLabel` ("RZiS śródroczny, stan na {date}"), `interimPayrollEstimate` (pl "Wynagrodzenia za {month} prawdopodobnie nie są jeszcze zaksięgowane. Przy średnim miesiącu ok. {payroll} zł wynik wyniósłby ok. {result} zł (szacunek)."; en/ru equivalents; {month} is the localized month name).

- [ ] **Step 1: Write the failing tests**
  - `get_current_result returns result with as-of date and caveat`: the mock gives `getLatestInterim` the default fixture values with periodTo `2026-12-12`, and now is `2026-12-12T10:00:00Z`. The output contains `12.12.2026` (or the locale date form the formatter already uses), `18 800`, the previous-period F, and the `interimCaveat` text. It does not contain `interimStale`.
  - `stale when more than 30 days`: now is `2027-01-20`, so the output contains `interimStale` with 39 days and the `interimHowTo` steps.
  - `none uploaded`: the service gives null, so the output contains `interimNone` and `interimHowTo`.
  - `currentMonthCovered false adds the caveat even when not stale`: periodTo `2026-11-30`, now `2026-12-05`.
  - `interimFreshness uses Warsaw time`: periodTo `2026-12-31`, now `2026-12-31T23:30:00Z` (00:30 on 1 January in Warsaw) gives `daysOld` 1 and `currentMonthCovered` false.
  - `list shows interim rows with interimLabel and no balance metrics`.
  - `get_financial_statement and compare never call getLatestInterim` (they rely on the annual-only service filters).
  - `FINANCIAL_STATEMENT_TOOL_NAMES has 4 entries`.
  - `payrollEstimate mid-month`: `('2026-12-12', 110000, 12000)` gives `fullMonths` 11, `monthlyPayroll` 10000, `month` 12, `estimatedResult` 2000.
  - `payrollEstimate month end -> null`: `('2026-11-30', 110000, -100)`.
  - `payrollEstimate January mid-month -> null` (`fullMonths` 0): `('2026-01-15', 5000, 100)`.
  - `payrollEstimate null or zero payroll -> null`.
  - `get_current_result shows the payroll estimate line mid-month and omits it at month end`.

- [ ] **Step 2: Run them to make sure they fail**
  Run: `cd packages/api && npx jest src/services/ai-chat/__tests__/financial-statement`
  Expected: FAIL.

- [ ] **Step 3: Implement.**
  - The tool description says: THE tool for "am I in profit or loss now", "jaki mam wynik w tym roku", "я в плюсе или в минусе"; it uses only the uploaded wFirma interim RZiS; never estimate the result from invoices or expenses.
  - Extend the prompt fragment at line 108 with the same rule.
  - The formatter shows the lines A, B (with B_I..B_IV), C, D, E and F, with the current and previous columns.

- [ ] **Step 4: Run the tests and make sure they pass** (plus `npx tsc --noEmit -p .` and `npx eslint` on the changed files).

- [ ] **Step 5: Commit**
```bash
git add packages/api/src/services/ai-chat packages/api/src/i18n
git commit -m "feat(api): get_current_result AI tool for year-to-date result"
```

### Task 4: Web chat accepts the XLSX

**Files:**
- Modify: `packages/web/src/components/chat/ChatInput.tsx` (line ~227 `accept`, line ~138 default label)
- Modify: `packages/web/src/components/chat/ChatContainer.tsx` (`handleStatementFile`, ~209-222)
- Modify: `packages/web/src/lib/api/financial-statements.ts` (`StatementSummary.kind`)
- Modify: `packages/web/src/i18n/locales/{pl,en,ru}.json`:
  - `attach.statement` becomes "Sprawozdanie / RZiS (XML, XLSX)" (en "Financial statement / RZiS (XML, XLSX)", ru "Отчётность / RZiS (XML, XLSX)").
  - New `financialStatement.autoMessageInterim`: pl "Wgrałem RZiS śródroczny na {date}. Jaki mam wynik od początku roku?"; en "I uploaded the interim RZiS as of {date}. What is my result year to date?"; ru "Я загрузил промежуточный RZiS на {date}. Какой у меня результат с начала года?".
- Test: `packages/web/src/components/chat/__tests__/ChatContainer.statement.test.tsx`, ChatInput tests

**Interfaces:**
- Consumes: the upload response `kind`, `periodTo` (Task 2).

- [ ] **Step 1: Write the failing tests**
  - `sends interim auto message for kind interim`: the mocked upload returns `{kind:'interim', periodTo:'2026-12-12', fiscalYear:2026}`, so `sendMessage` is called once with `autoMessageInterim` with `{date}` = `2026-12-12`.
  - `annual auto message unchanged for kind annual`.
  - `statement input accepts xml and xlsx`: the `accept` attribute contains `.xml` and `.xlsx`.

- [ ] **Step 2: Run them to make sure they fail**
  Run: `cd packages/web && npx jest src/components/chat`
  Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `accept=".xml,.xlsx,text/xml,application/xml,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"`.
  - Choose the auto message by `kind`.

- [ ] **Step 4: Run the tests and make sure they pass** (plus `npm run lint --workspace=@accounting-ai-agent/web` or the package's lint script).

- [ ] **Step 5: Commit**
```bash
git add packages/web/src/components/chat packages/web/src/lib/api/financial-statements.ts packages/web/src/i18n/locales
git commit -m "feat(web): upload interim RZiS XLSX from the chat"
```

### Task 5: Documentation

**Files:**
- Modify: `docs/FINANCIAL_STATEMENTS.md`:
  - a section "Interim RZiS (wFirma XLSX)" covering the export steps, year-to-date rule, freshness and the `kind` column;
  - the `.xlsx` upload rule;
  - the `result_mismatch` warning;
  - the `get_current_result` tool.
- Modify: `CLAUDE.md`:
  - the FinancialStatementService entry mentions the interim XLSX and `get_current_result`;
  - the tool counts go from "61 domain tools — up to 85" to "62 domain tools — up to 86".
- Modify: `docs/AI_AGENTS.md` if it lists the financial statement tools.

- [ ] **Step 1: Update the docs.**
- [ ] **Step 2: Verify** with `cd packages/api && npx jest` (all green) and `npx tsc --noEmit -p .`; also `cd packages/web && npx jest src/components/chat`.
- [ ] **Step 3: Commit**
```bash
git add docs/FINANCIAL_STATEMENTS.md CLAUDE.md docs/AI_AGENTS.md
git commit -m "docs: interim RZiS upload and get_current_result"
```
