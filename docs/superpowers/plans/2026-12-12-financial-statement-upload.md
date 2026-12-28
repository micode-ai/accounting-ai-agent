# Financial Statement (e-sprawozdanie XML) Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users upload an e-sprawozdanie finansowe XML in the web chat; it is parsed, stored per scope + company + period, and the AI explains RZiS/bilans through three read-only tools.

**Architecture:** Pure parser (`statement-parser.ts`) → `FinancialStatementService` (scope, permissions, upsert, consistency checks) → REST route `/api/financial-statements` + LangChain tools. Web chat gets a second attach option; after upload it sends one normal chat message so the explanation runs through the existing AI stream.

**Tech Stack:** Express, Prisma/PostgreSQL, Zod, xml2js (already a dep), multer, LangChain `tool`, Jest (api), Next.js 15 / React 19 / Vitest (web).

**Spec:** `docs/superpowers/specs/2026-12-12-financial-statement-upload-design.md`

## Global Constraints

- Branch `feature/financial-statements` (from `origin/development`); PR targets `development`; needs an AIA tracker issue.
- Commit messages: plain English, **no** Co-Authored-By / "Generated with" lines (hook rejects them).
- AI tools use `(tool as any)(fn, { name, description, schema })` — never `new DynamicStructuredTool` (tsc OOM).
- Singletons via `*.instance.ts`.
- Upload limit **5 MB**, one file; accepted: `.xml` name with mimetype `text/xml` | `application/xml` | `application/octet-stream`.
- Amounts stored in **zł** (`unitMultiplier` 1 or 1000 applied at parse time).
- Never compute a missing key metric — `null`.
- Real user XML files are **never committed**; only anonymized fixtures.
- Localized output pl/en/ru for tool text and API errors.
- Error codes (exact): `invalid_file`, `file_too_large`, `invalid_xml`, `unsupported_format`, `missing_period`, `not_allowed`, `not_found`. Warning codes (exact): `balance_mismatch`, `net_result_not_found`, `nip_mismatch`, `prior_year_mismatch`.

## Review Focus

1. File with a UTF-8 BOM or Windows line endings — must parse like a clean file (Task 1 test `parses file with BOM`).
2. A valid XML that is not a financial statement (e.g. a JPK or KSeF invoice) — must fail with `unsupported_format`, not crash or store garbage (Task 1 test `rejects non-statement xml`).
3. Malicious XML with a DOCTYPE / external entity — must be rejected as `invalid_xml` without resolving anything (Task 1 test `rejects doctype`).
4. A member uploading over an admin's statement for the same company+period — 403 `not_allowed`, the existing row unchanged (Task 3 test `replace by non-uploader member is rejected`).
5. Uploading 2024 *after* 2025 — the prior-year check must still run, from the other direction (Task 3 test `prior_year_mismatch detected when older year uploaded second`).

---

## File Structure

```
packages/api/prisma/schema.prisma                                   (modify: enums + model)
packages/api/prisma/migrations/<ts>_financial_statements/migration.sql (create)
packages/api/src/services/scope.ts                                   (create: resolveDataScope)
packages/api/src/services/reminders/reminders.service.ts             (modify: use resolveDataScope)
packages/api/src/services/financial-statements/
  statement.types.ts          types + error/warning classes
  statement-labels.ts         Polish labels for top-level codes
  statement-parser.ts         pure parser
  financial-statement.service.ts
  financial-statement.instance.ts
  __tests__/fixtures/mikro-2024-old.xml, mikro-2025-new.xml  (anonymized)
  __tests__/statement-parser.test.ts
  __tests__/financial-statement.service.test.ts
packages/api/src/routes/financial-statement.routes.ts  (+ __tests__/financial-statement.routes.test.ts)
packages/api/src/index.ts                               (mount)
packages/api/src/i18n/locales/{pl,en,ru}.json + i18n/index.ts (financialStatements section)
packages/api/src/services/ai-chat/formatters/financial-statement.formatter.ts (+ index export)
packages/api/src/services/ai-chat/tools/financial-statement.tools.ts (+ index registration)
packages/api/src/services/ai-chat/__tests__/financial-statement.tools.test.ts
packages/api/src/services/ai-chat/prompt-fragments.ts   (one line)
packages/web/src/lib/api/financial-statements.ts
packages/web/src/components/chat/ChatInput.tsx, ChatContainer.tsx
packages/web/src/i18n/locales/{pl,en,ru}.json
docs/FINANCIAL_STATEMENTS.md, CLAUDE.md, docs/AI_AGENTS.md
```

---

### Task 1: Anonymized fixtures + pure parser

**Files:**
- Create: `packages/api/src/services/financial-statements/statement.types.ts`, `statement-labels.ts`, `statement-parser.ts`
- Create: `__tests__/fixtures/mikro-2024-old.xml`, `__tests__/fixtures/mikro-2025-new.xml`
- Test: `__tests__/statement-parser.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type StatementVariant = 'inna' | 'mala' | 'mikro';
  type RzisFormValue = 'porownawczy' | 'kalkulacyjny' | null;
  interface StatementLine { code: string; label: string; current: number | null; previous: number | null; children?: StatementLine[] }
  interface KeyMetrics { revenue: number|null; operatingResult: number|null; grossResult: number|null; netResult: number|null; totalAssets: number|null; equity: number|null }
  interface StatementHeader { periodFrom: string /*YYYY-MM-DD*/; periodTo: string; variant: StatementVariant; rzisForm: RzisFormValue; unitMultiplier: 1 | 1000; schemaVersion: string | null; companyName: string | null; nip: string | null; krs: string | null }
  interface ParsedStatement { header: StatementHeader; balanceSheet: { assets: StatementLine; liabilities: StatementLine } | null; incomeStatement: StatementLine | null; metrics: KeyMetrics; previousYearMetrics: KeyMetrics; attachments: string[] /* file names only */; warnings: string[] }
  class StatementParseError extends Error { code: 'invalid_xml' | 'unsupported_format' | 'missing_period' }
  async function parseStatement(xml: string): Promise<ParsedStatement>
  function normalizeNip(nip: string | null): string   // digits only, '' when null
  ```

- [ ] **Step 1: Create anonymized fixtures.** Copy the two real files from `C:/Users/perev/AppData/Local/Temp/claude/s/125931723781/scratchpad/fixtures/` (`sf-2024-mikro.xml` → `mikro-2024-old.xml`, `sf-2025-mikro.xml` → `mikro-2025-new.xml`) with a throwaway script kept in the scratchpad (not committed) that replaces: company name → `Przykładowa Sp. z o.o.`, NIP → `1234563218`, KRS → `0000000000`, every address field → `Testowa`/`00-000`, every free-text policy (`<…:P_…>` text longer than 40 chars) → `Opis zasad.`, each `Zawartosc` base64 → `UEsDBA==`. Keep all amounts and dates. Verify with `grep -ciE "micode|5833510147|0001108050|heweliusza" fixtures/*` → `0`.

- [ ] **Step 2: Write failing tests** in `statement-parser.test.ts`:
  ```ts
  test('parses old MF schema (2024)', async () => {
    const p = await parseStatement(read('mikro-2024-old.xml'));
    expect(p.header).toMatchObject({ periodFrom: '2024-05-29', periodTo: '2024-12-31', variant: 'mikro', rzisForm: null, unitMultiplier: 1, schemaVersion: '1-3', nip: '1234563218' });
    expect(p.metrics).toEqual({ revenue: 119433.5, operatingResult: null, grossResult: null, netResult: 12114.3, totalAssets: 23475.93, equity: 17114.3 });
  });
  test('parses new CRD schema with Dokument wrapper (2025)', async () => {
    const p = await parseStatement(read('mikro-2025-new.xml'));
    expect(p.header).toMatchObject({ periodFrom: '2025-01-01', periodTo: '2025-12-31', schemaVersion: '1-0E' });
    expect(p.metrics).toMatchObject({ revenue: 195068.28, netResult: -1831.57, totalAssets: 20587.49, equity: 14356.89 });
    expect(p.previousYearMetrics).toMatchObject({ revenue: 119433.5, netResult: 11188.46, equity: 16188.46 });
  });
  test('builds line tree', async () => {
    const p = await parseStatement(read('mikro-2025-new.xml'));
    const b = p.incomeStatement!.children!.find(l => l.code === 'B')!;
    expect(b.children!.map(c => c.code)).toEqual(['B_I', 'B_II', 'B_III', 'B_IV']);
    expect(b.children![2]).toMatchObject({ current: 181114.32, previous: 89419.78 });
    expect(p.balanceSheet!.assets.code).toBe('Aktywa');
  });
  test('drops embedded attachments, keeps names', async () => {
    const p = await parseStatement(read('mikro-2025-new.xml'));
    expect(JSON.stringify(p)).not.toContain('UEsDBA==');
    expect(p.attachments.length).toBeGreaterThan(0);
  });
  test('WTysiacach multiplies amounts by 1000', ...)      // fixture string: replace root/KodSprawozdania with *WTysiacach in the 2024 file in-test
  test('balance_mismatch warning when Aktywa != Pasywa', ...) // mutate Pasywa KwotaA in-test
  test('parses file with BOM', ...)                        // '\uFEFF' + 2024 file, CRLF line endings
  test('rejects non-statement xml', ...)                   // '<JPK><Naglowek/></JPK>' → code 'unsupported_format'
  test('rejects doctype', ...)                             // '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>' → 'invalid_xml'
  test('unwraps XAdES enveloping signature', ...)          // wrap 2025 file in <ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:Object>…</ds:Object></ds:Signature> (strip its <?xml?> line) → same metrics
  test('ignores enveloped signature child', ...)           // insert <ds:Signature>…</ds:Signature> as last child of JednostkaMikro → same metrics
  test('rejects garbage', ...)                             // 'not xml' → 'invalid_xml'
  test('missing OkresDo → missing_period', ...)
  test('normalizeNip', () => { expect(normalizeNip('583-351-01-47')).toBe('5833510147'); expect(normalizeNip(null)).toBe(''); });
  ```

- [ ] **Step 3: Run** `npx jest src/services/financial-statements/__tests__/statement-parser.test.ts` (in `packages/api`). Expected: FAIL (module not found).

- [ ] **Step 4: Implement.** Approach:
  - Reject any input containing `<!DOCTYPE` (case-insensitive) → `invalid_xml` before parsing. Strip BOM.
  - `xml2js.parseStringPromise(xml, { explicitArray: false, tagNameProcessors: [processors.stripPrefix], attrNameProcessors: [processors.stripPrefix] })`; parse failure → `invalid_xml`.
  - Unwrap: root `Signature` → `Object` (first child that is a statement root or `Dokument`); a `Signature` child of the statement is skipped by the walker. Root `Dokument` → `TrescDokumentu` → first child whose name starts with `Jednostka`. Root name (after unwrap) `JednostkaMikro|JednostkaMala|JednostkaInna` (+ optional `WTysiacach`/`WZlotych` suffix; also detect `WTysiacach` from `KodSprawozdania` text) → variant; otherwise `unsupported_format`.
  - Header: `Naglowek.OkresOd/OkresDo` (missing → `missing_period`), `KodSprawozdania.$.wersjaSchemy`; company name/NIP/KRS: search the `WprowadzenieDoSprawozdaniaFinansowego`/`InformacjeOgolne*` subtree for the first `NazwaFirmy`, `NIP`, `KRS` local names.
  - Sections: first key matching `/^Bilans/` and `/^RZiS/`; `RZiSPor`/`RZiSKalk` set `rzisForm` (Mikro: `null`). Recursive walk: every object having `KwotaA` or `KwotaB` → `StatementLine`, children = keys other than `KwotaA/KwotaB/$` in document order. Amount parse `Number(text) * unitMultiplier`, rounded to 2 decimals; non-numeric → `null`.
  - Metrics mapping table keyed by variant: mikro `{ revenue: 'A', netResult: 'F', totalAssets: 'Aktywa', equity: 'Pasywa_A' }` (operating/gross absent). Inna/Mała entries left as `{}` with a `// TODO confirm with MF samples` — not in scope of this plan's tests; missing → `null` + `net_result_not_found` warning when `netResult` is null.
  - `Plik` nodes: push `Nazwa` to `attachments`, never descend into `Zawartosc`.
  - `statement-labels.ts`: `Record<string, string>` for mikro top-level codes (`Aktywa`: 'Aktywa razem', `Aktywa_A`: 'A. Aktywa trwałe', …, `A`: 'A. Przychody podstawowej działalności operacyjnej', …, `F`: 'F. Zysk/strata netto'); label = dictionary ?? code.

- [ ] **Step 5: Run tests.** Expected: all PASS.

- [ ] **Step 6: Commit** `feat(api): parse e-sprawozdanie finansowe XML (mikro, old and new MF schema)`

---

### Task 2: Prisma model + shared scope helper

**Files:**
- Modify: `packages/api/prisma/schema.prisma` (add after `CustomReminder`)
- Create: migration via `npx prisma migrate dev --name financial_statements --create-only` (requires `npm run docker:up`)
- Create: `packages/api/src/services/scope.ts`
- Modify: `packages/api/src/services/reminders/reminders.service.ts:80-89` (delegate to helper)

**Interfaces:**
- Produces:
  ```ts
  // scope.ts
  export type DataScope = { type: 'user' | 'organization'; id: string; isOrgAdmin: boolean };
  export async function resolveDataScope(prisma: PrismaClient, userId: string): Promise<DataScope>
  ```
  Prisma model `FinancialStatement` exactly as in the spec (fields: scopeType `ReminderScopeType`, scopeId, fiscalYear, periodFrom, periodTo, variant, rzisForm, unitMultiplier, schemaVersion, companyName, nip, nipKey, revenue, operatingResult, grossResult, netResult, totalAssets, equity, parsed, rawXml, fileName, uploadedById, createdAt, updatedAt; `@@unique([scopeType, scopeId, nipKey, periodFrom, periodTo])`, `@@index([scopeType, scopeId, fiscalYear])`, `@@map("financial_statements")`), enums `FinancialStatementVariant { inna mala mikro }`, `RzisForm { porownawczy kalkulacyjny }`.

- [ ] **Step 1: Failing test** `src/services/__tests__/scope.test.ts`: active member → `{ type: 'organization', id: orgId, isOrgAdmin: false }`; active admin → `isOrgAdmin: true`; pending member → `{ type: 'user', id: userId, isOrgAdmin: false }`; no org → user scope. Mock `prisma.user.findUnique` returning `{ organizationId, orgMembershipStatus, orgRole }`.
- [ ] **Step 2: Run** `npx jest src/services/__tests__/scope.test.ts` → FAIL.
- [ ] **Step 3: Implement** `resolveDataScope`; make `RemindersService.resolveScope` return `{ type, id }` from it (keep its signature).
- [ ] **Step 4: Add schema + create migration**, then `npm run prisma:generate`.
- [ ] **Step 5: Run** `npx jest src/services/__tests__/scope.test.ts src/services/reminders` and `npx tsc --noEmit -p packages/api` → PASS / no errors.
- [ ] **Step 6: Commit** `feat(api): FinancialStatement model and shared data scope helper`

---

### Task 3: FinancialStatementService

**Files:**
- Create: `financial-statement.service.ts`, `financial-statement.instance.ts`
- Test: `__tests__/financial-statement.service.test.ts`

**Interfaces:**
- Consumes: `parseStatement`, `normalizeNip`, `StatementParseError` (Task 1); `resolveDataScope` (Task 2).
- Produces:
  ```ts
  interface StatementSummary { id: string; periodFrom: string; periodTo: string; fiscalYear: number; variant: StatementVariant; companyName: string|null; nip: string|null; metrics: KeyMetrics; warnings: StatementWarning[]; replaced: boolean }
  interface StatementWarning { code: 'balance_mismatch'|'net_result_not_found'|'nip_mismatch'|'prior_year_mismatch'; details?: Record<string, number|string> }
  class StatementAccessError extends Error { code: 'not_allowed' | 'not_found' }
  class FinancialStatementService {
    constructor(deps: { prisma: PrismaClient; getCompanyNip: (userId: string) => Promise<string | null> })
    upload(userId: string, xml: string, fileName: string | null): Promise<StatementSummary>
    list(userId: string): Promise<StatementSummary[]>                         // newest periodTo first
    getByYear(userId: string, year: number, nip?: string): Promise<Array<StatementSummary & { parsed: ParsedStatement }>>
    compare(userId: string, years: number[], nip?: string): Promise<StatementSummary[]>
    delete(userId: string, id: string): Promise<void>
  }
  ```
  `getCompanyNip` in the instance file: wFirma company NIP via the existing company service, `null` when wFirma not connected or on any error.

- [ ] **Step 1: Failing tests** (Prisma mocked with jest fns; parser real, fixtures from Task 1):
  - `upload stores under org scope with nipKey and metrics` — asserts `upsert` where-key `{ scopeType:'organization', scopeId, nipKey:'1234563218', periodFrom: Date(2025-01-01), periodTo: Date(2025-12-31) }`, `fiscalYear: 2025`, `netResult: -1831.57`, `replaced: false`.
  - `re-upload by uploader replaces` → `replaced: true`.
  - `replace by non-uploader member is rejected` → throws `StatementAccessError('not_allowed')`, no upsert call.
  - `replace by org admin allowed`.
  - `nip_mismatch warning when wFirma NIP differs` (getCompanyNip → `'9999999999'`); no warning when it returns `null`.
  - `prior_year_mismatch detected when newer year uploaded second` — stored 2024 row (netResult 12114.30, equity 17114.30); uploading 2025 yields warning with `details: { field: 'netResult', stored: 12114.3, reported: 11188.46 }` (and one for equity).
  - `prior_year_mismatch detected when older year uploaded second` — stored 2025 row whose `parsed.previousYearMetrics` disagree; uploading 2024 yields the same warning.
  - Prior-year row = same scope + nipKey with `periodTo` = new `periodFrom − 1 day`.
  - `getByYear returns only own scope` — `findMany` called with scope filter + `fiscalYear`.
  - `delete by non-uploader member → not_allowed`; unknown id / other scope → `not_found`.
- [ ] **Step 2: Run** `npx jest src/services/financial-statements/__tests__/financial-statement.service.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Metric comparison tolerance: `Math.abs(a-b) >= 0.01`. Compare fields `revenue, netResult, totalAssets, equity`. Warnings persisted inside `parsed.warnings` as codes; full objects returned in the summary. Prisma Decimal → number in summaries.
- [ ] **Step 4: Run** tests → PASS.
- [ ] **Step 5: Commit** `feat(api): FinancialStatementService with scope, permissions and prior-year check`

---

### Task 4: REST route + API i18n

**Files:**
- Create: `packages/api/src/routes/financial-statement.routes.ts`
- Modify: `packages/api/src/index.ts` (import + `app.use('/api/financial-statements', financialStatementRoutes)` next to `/api/ocr`)
- Modify: `packages/api/src/i18n/locales/{pl,en,ru}.json` (section `financialStatements`), `src/i18n/index.ts` (`getFinancialStatementTranslations`)
- Test: `packages/api/src/routes/__tests__/financial-statement.routes.test.ts`

**Interfaces:**
- Consumes: `financialStatementService` instance, `StatementParseError`, `StatementAccessError`.
- Produces: `POST /upload` (multipart field `file`) → `200 { success: true, data: StatementSummary }`; `GET /` → `{ success, data: StatementSummary[] }`; `GET /:id`; `DELETE /:id` → `204`. Errors `{ success: false, error: <code>, message: <localized> }` with status: `invalid_file` 400, `file_too_large` 413, `invalid_xml` 422, `unsupported_format` 422, `missing_period` 422, `not_allowed` 403, `not_found` 404.
- i18n keys (`financialStatements.*`): `invalidFile, fileTooLarge, invalidXml, unsupportedFormat, missingPeriod, notAllowed, notFound, warnBalanceMismatch, warnNetResultNotFound, warnNipMismatch, warnPriorYearMismatch, colItem, colCurrent, colPrevious, colChange, headingRzis, headingBilans, noStatements, chooseCompany, errorFetch` — used by Tasks 4 and 5.

- [ ] **Step 1: Failing tests** (supertest, service mocked, auth middleware mocked like existing route tests): `.xml` with `text/xml` → 200 and service called with file text + original name; `.png` → 400 `invalid_file`; 6 MB → 413 `file_too_large`; service throws `unsupported_format` → 422 localized (`pl`); `not_allowed` → 403; unauthenticated → 401; `GET /` returns list; `DELETE /:id` non-uuid → 400.
- [ ] **Step 2: Run** `npx jest src/routes/__tests__/financial-statement.routes.test.ts` → FAIL.
- [ ] **Step 3: Implement** following `ocr.routes.ts` (multer memory storage, `handleUpload` mapping multer errors, `rateLimiter` like OCR, Zod for params, `userLocale`). Decode buffer as UTF-8.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): /api/financial-statements upload, list, get, delete`

---

### Task 5: AI tools, formatter, prompt line, docs

**Files:**
- Create: `ai-chat/formatters/financial-statement.formatter.ts` (export from `formatters/index.ts`)
- Create: `ai-chat/tools/financial-statement.tools.ts` (export + register in `createAllTools` next to `createReminderTools`, `tools/index.ts:337`)
- Modify: `ai-chat/prompt-fragments.ts` (one sentence in the shared fragments)
- Test: `ai-chat/__tests__/financial-statement.tools.test.ts`
- Docs: create `docs/FINANCIAL_STATEMENTS.md`; update `CLAUDE.md` (Key Services entry `FinancialStatementService`, tool count +3, Documentation list), `docs/AI_AGENTS.md` tool table.

**Interfaces:**
- Consumes: `FinancialStatementService` methods `list`, `getByYear`, `compare` (Task 3); translations (Task 4).
- Produces: `FINANCIAL_STATEMENT_TOOL_NAMES = ['list_financial_statements', 'get_financial_statement', 'compare_financial_statements'] as const`;
  `createFinancialStatementTools(service: Pick<FinancialStatementService,'list'|'getByYear'|'compare'>, userId: string, locale: Locale): StructuredToolInterface[]`;
  formatters `formatStatementList(list, locale)`, `formatStatement(s, section: 'rzis'|'bilans'|'all', locale)`, `formatStatementComparison(list, locale)` → markdown strings.
  Tool schemas: `get_financial_statement { year: int 2000-2100, section?: 'rzis'|'bilans'|'all' (default 'all'), nip?: string }`; `compare_financial_statements { years: int[] min 2 max 5, nip?: string }`.

- [ ] **Step 1: Failing tests:**
  - tool names equal `FINANCIAL_STATEMENT_TOOL_NAMES`.
  - `get_financial_statement` for 2025 (`pl`) output contains `195 068,28`, `-1 831,57` (pl number format, as existing formatters do), and the prior-year column `11 188,46`.
  - output lists the `prior_year_mismatch` warning text when present in summary warnings.
  - two companies in the same year and no `nip` → output contains `chooseCompany` text and both company names, no tables.
  - empty list → `noStatements` text; service throws → `Error: ` + `errorFetch`.
  - en/ru smoke: headings localized.
- [ ] **Step 2: Run** `npx jest src/services/ai-chat/__tests__/financial-statement.tools.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Tables: `| item | current | previous | change % |`, top two tree levels; change % blank when previous is 0/null. Tool descriptions must say: data comes from the user's uploaded e-sprawozdanie; wFirma API cannot provide RZiS/bilans; if nothing is stored, tell the user to upload the XML via the paperclip → "Sprawozdanie finansowe (XML)". Prompt line (EN, in shared fragment): "For RZiS / bilans / year-end result questions use the financial statement tools (data from the user's uploaded e-sprawozdanie XML; the wFirma API does not provide these reports). Mention any warnings they return."
- [ ] **Step 4: Run** tool tests + `npx jest src/services/ai-chat` + `npx tsc --noEmit -p packages/api` → PASS.
- [ ] **Step 5: Commit** `feat(api): financial statement AI tools and formatter`

---

### Task 6: Web upload

**Files:**
- Create: `packages/web/src/lib/api/financial-statements.ts`
- Modify: `packages/web/src/components/chat/ChatInput.tsx` (attach menu + second hidden input), `ChatContainer.tsx` (handler, next to `handleReceiptPhoto` ~line 188)
- Modify: `packages/web/src/i18n/locales/{pl,en,ru}.json` (`chat.attach.*`, `financialStatement.*`)
- Test: `packages/web/src/components/chat/__tests__/ChatInput.test.tsx` (extend or create), `ChatContainer` handler test if a pattern exists for receipt.

**Interfaces:**
- Consumes: `POST /api/financial-statements/upload` (Task 4).
- Produces: `uploadFinancialStatement(file: File, locale: string): Promise<StatementSummary>` (axios, `withCredentials` / auth header as `lib/api/ocr.ts`); `ChatInput` prop `onStatementFile?: (file: File) => void`; `data-testid="statement-file-input"`.
- Exact auto-message copy (`financialStatement.autoMessage`, `{year}` placeholder):
  - pl: `Wgrałem sprawozdanie finansowe za {year}. Wyjaśnij, jak zamknął się rok.`
  - en: `I uploaded the financial statement for {year}. Explain how the year closed.`
  - ru: `Загрузил финансовую отчётность за {year}. Объясни, как закрылся год.`
- Menu labels (`chat.attach.receipt` / `chat.attach.statement`): pl `Zdjęcie paragonu` / `Sprawozdanie finansowe (XML)`; en `Receipt photo` / `Financial statement (XML)`; ru `Фото чека` / `Финансовая отчётность (XML)`.

- [ ] **Step 1: Failing tests:** clicking attach shows both menu items; choosing statement and selecting a `.xml` file calls `onStatementFile` with it; statement input has `accept=".xml,text/xml,application/xml"`; receipt flow unchanged (existing tests still pass). Container: on success calls `sendMessage` once with the localized auto message for `fiscalYear`; on API error shows the server `message` and does not send.
- [ ] **Step 2: Run** `npm run test --filter=@accounting-ai-agent/web -- ChatInput` → FAIL.
- [ ] **Step 3: Implement.** Container: the upload is not conversation-bound (no `createConversation` before it); call `uploadFinancialStatement`, then `sendMessage(autoMessage, undefined, ttsEnabled)`; reuse the receipt error banner state (rename to `attachError`). Disable both attach items while uploading or `isLoading`.
- [ ] **Step 4: Run** web tests + `npm run lint --filter=@accounting-ai-agent/web` + `npm run build --filter=@accounting-ai-agent/web` → PASS.
- [ ] **Step 5: Commit** `feat(web): upload financial statement XML from the chat`

---

### Task 7: End-to-end check

- [ ] **Step 1:** `npm run docker:up`, `npm run prisma:migrate`, `npm run dev`.
- [ ] **Step 2:** In the web chat upload the **real** 2024 file, then 2025 (from the scratchpad path). Expected: AI explains 2025 (revenue 195 068,28, net −1 831,57, wages driver) and mentions the prior-year mismatch of 925,84 in net result and equity.
- [ ] **Step 3:** Ask "jaki był wynik w 2024?" in a new conversation — answered from stored data without re-upload.
- [ ] **Step 4:** `npm run test` and `npm run build` at repo root → green. Push, open PR to `development` with AIA issue.
