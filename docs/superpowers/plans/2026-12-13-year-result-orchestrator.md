# Year Result Orchestrator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One AI tool, `estimate_year_result`, that answers "how much did I earn this year" from the best available source with a source/confidence label.

**Architecture:** A pure orchestrator (`YearResultService`) walks injected sources in a fixed order and returns a typed result; a sources adapter wires the real services (statements, wFirma, KSeF, AI Budget); a LangChain tool formats the result for the model. Fail soft per level.

**Tech Stack:** TypeScript, Jest, Prisma, LangChain `tool`, Zod.

**Spec:** `docs/superpowers/specs/2026-12-13-year-result-orchestrator-design.md`

## Global Constraints

- Order: interim RZiS → wFirma KPiR → wFirma documents → own data (KSeF + AI Budget company expenses) → none. Stop at the first level with data.
- Do not call wFirma when the RZiS level answered.
- "wFirma connected" = `credentialsService.getWFirmaCredentials(userId)` is non-null. NOT the presence of a `WFirmaIntegrationService`: `getServiceForUser` falls back to a default env-configured service when the user has none.
- AI Budget: only the company account via `AiBudgetAccountsService.getCompanyAccount(userId)`; exclude `isDebt` and `isSplitReceivable` rows.
- Never present an estimate as the accounting result; never report taxes or ZUS as unpaid.
- Tool result text in English (the model answers in the user's language). Commit messages and GitHub texts in English, no attribution lines.

## Review Focus

- A level that throws (wFirma 5xx, Prisma error) → chain continues, result lists that source under `unavailable`. Test in Task 1.
- KPiR returns entries but all zero income/expense (full-accounting company) → treated as "no data", go to documents. Test in Task 1.
- Interim RZiS with `netResult: null` (parse gap) → not used, go on. Test in Task 1.
- AI Budget company expenses in non-PLN currencies → summed only for PLN, other currencies listed, never mixed. Test in Task 2.
- User without wFirma credentials but env default wFirma configured → must NOT use wFirma levels. Test in Task 2.

---

### Task 1: Orchestrator service

**Files:**
- Create: `packages/api/src/services/year-result/year-result.service.ts`
- Test: `packages/api/src/services/year-result/year-result.service.test.ts`

**Interfaces:**
- Produces:
```ts
export interface YearResultSources {
  interim(userId: string, year: number): Promise<{ netResult: number | null; revenue: number | null; periodTo: string } | null>;
  wfirmaConnected(userId: string): Promise<boolean>;
  kpir(userId: string, year: number): Promise<{ income: number; expense: number }>; // summed over the year
  documents(userId: string, year: number): Promise<{ revenue: number; expenses: number }>;
  ksef(userId: string, year: number): Promise<{ salesGross: number; salesCount: number; purchasesGross: number; purchasesCount: number }>;
  companyExpenses(userId: string, year: number): Promise<{ totalPln: number; count: number; otherCurrencies: string[] } | null>; // null = no company account
}
export type YearResultSource = 'rzis' | 'kpir' | 'documents' | 'ksef' | 'ai_budget';
export type YearResult = { year: number; unavailable: YearResultSource[] } & (
  | { level: 'rzis'; netResult: number; revenue: number | null; asOf: string }
  | { level: 'kpir'; income: number; expense: number; result: number }
  | { level: 'documents'; revenue: number; expenses: number; result: number }
  | { level: 'own_data'; ksef: { salesGross: number; salesCount: number; purchasesGross: number; purchasesCount: number } | null;
      bank: { totalPln: number; count: number; otherCurrencies: string[] } | null }
  | { level: 'none' }
);
export class YearResultService {
  constructor(sources: YearResultSources);
  estimate(userId: string, year: number): Promise<YearResult>;
}
```

- [ ] **Step 1: Write the failing tests** (mock `YearResultSources` with `jest.fn()`)
  - `uses the interim RZiS and never calls wFirma`: interim → `{ netResult: 12000, revenue: 50000, periodTo: '2026-12-12' }` ⇒ `{ level: 'rzis', netResult: 12000, asOf: '2026-12-12' }`; `wfirmaConnected`, `kpir`, `documents` not called.
  - `skips an interim RZiS without a net result`: interim `netResult: null`, connected, kpir `{income: 100, expense: 40}` ⇒ level `kpir`, `result: 60`.
  - `falls through an all-zero KPiR to documents`: kpir `{0,0}`, documents `{ revenue: 1500, expenses: 300 }` ⇒ level `documents`, `result: 1200`.
  - `uses own data when wFirma is not connected`: connected false; ksef `{ salesGross: 1230, salesCount: 1, purchasesGross: 0, purchasesCount: 0 }`; companyExpenses `{ totalPln: 400, count: 3, otherCurrencies: [] }` ⇒ level `own_data` with both; `kpir`/`documents` not called.
  - `own data with only one side`: ksef all zero, companyExpenses non-null ⇒ `own_data`, `ksef: null`, `bank` set.
  - `returns none when nothing has data`: ksef zeros, companyExpenses null ⇒ `{ level: 'none' }`.
  - `a failing level is reported and skipped`: interim throws, kpir throws, documents ok ⇒ level `documents`, `unavailable: ['rzis', 'kpir']`.

- [ ] **Step 2: Run** `npx jest src/services/year-result` (from `packages/api`) → FAIL (module not found).

- [ ] **Step 3: Implement `YearResultService.estimate`** in `year-result.service.ts`. Each level in its own try/catch; on throw push its source to `unavailable` and `logger.warn` with `{ userId, year, source }`. A level "has data" when: rzis `netResult !== null`; kpir `income !== 0 || expense !== 0`; documents always (it ran) — but only reached when connected; ksef `salesCount + purchasesCount > 0`; bank non-null. Round money to 2 decimals.

- [ ] **Step 4: Run** the same command → PASS.

- [ ] **Step 5: Commit** `git commit -m "feat(api): year result orchestrator over RZiS, KPiR, wFirma documents and own data"`

### Task 2: Real sources adapter

**Files:**
- Create: `packages/api/src/services/year-result/year-result.sources.ts`
- Create: `packages/api/src/services/year-result/year-result.instance.ts`
- Test: `packages/api/src/services/year-result/year-result.sources.test.ts`

**Interfaces:**
- Consumes: `YearResultSources` (Task 1); `FinancialStatementService.getLatestInterim(userId, year)` → `metrics.netResult`, `metrics.revenue`, `periodTo`; `WFirmaIntegrationService.getTaxRegisters({ year })` → `sums: TaxRegisterSum[]` (`income`, `expense`); `getFinancialData(year)` → `FinancialData`; `AiBudgetAccountsService.getCompanyAccount(userId)` → `AccountRow | null`.
- Produces: `createYearResultSources(deps: YearResultSourceDeps): YearResultSources` and `yearResultService: YearResultService` (instance file).
```ts
export interface YearResultSourceDeps {
  statements: Pick<FinancialStatementService, 'getLatestInterim'>;
  credentials: Pick<CredentialsService, 'getWFirmaCredentials'>;
  wfirmaFor(userId: string): Promise<Pick<WFirmaIntegrationService, 'getTaxRegisters' | 'getFinancialData'>>;
  prisma: Pick<PrismaClient, 'kSeFInvoiceStatus' | 'aiBudgetExpense'>;
  companyAccount(userId: string): Promise<{ id: string } | null>; // null when AI Budget not configured/connected
  onWFirmaCall?(userId: string): Promise<void>; // usage tracking (incrementWFirmaUsage)
}
```

- [ ] **Step 1: Write the failing tests** (plain object mocks)
  - `kpir sums income and expense over all monthly sums`: sums `[{income:100,expense:30},{income:50,expense:20}]` ⇒ `{ income: 150, expense: 50 }`.
  - `wfirmaConnected is false without user credentials`: `getWFirmaCredentials` → null ⇒ false (env default service must not count).
  - `ksef groups by direction for the year, excluding rejected/failed/pending`: `prisma.kSeFInvoiceStatus.groupBy` (or `findMany`) called with `userId`, `invoiceDate` in `[2026-01-01, 2027-01-01)`, `status in ['sent','accepted','completed']`; returns sent 1230 (1 doc), received 615 (1 doc) ⇒ `{ salesGross: 1230, salesCount: 1, purchasesGross: 615, purchasesCount: 1 }`.
  - `company expenses sum PLN only and list other currencies`: rows PLN 100, PLN 50.5, EUR 20 ⇒ `{ totalPln: 150.5, count: 2, otherCurrencies: ['EUR'] }`; query filters `accountId`, year range, `isDebt: false`, `isSplitReceivable: false`.
  - `company expenses is null without a company account`.

- [ ] **Step 2: Run** `npx jest src/services/year-result` → FAIL.

- [ ] **Step 3: Implement `createYearResultSources`.** `documents` reuses the AIA-141 cache: read/write `WFirmaCacheService` `'financial'` key `financial_v2_${year}` (same as `financial.tool.ts`); call `onWFirmaCall` only on a real wFirma request. `interim` maps `getLatestInterim` to `{ netResult: metrics.netResult, revenue: metrics.revenue, periodTo }`.

- [ ] **Step 4: Implement `year-result.instance.ts`** wiring: `financialStatementService` instance, `credentialsService`, `wfirmaServiceFactory.getServiceForUser`, `prisma`, AI Budget `accounts.getCompanyAccount` from the ai-budget instance (return null when AI Budget is not configured), `incrementWFirmaUsage` via `subscriptionService`.

- [ ] **Step 5: Run** the tests and `npx tsc --noEmit -p .` → PASS / clean.

- [ ] **Step 6: Commit** `git commit -m "feat(api): wire year result sources (statements, wFirma, KSeF, AI Budget company account)"`

### Task 3: Tool, prompt routing, registration

**Files:**
- Create: `packages/api/src/services/ai-chat/tools/year-result.tool.ts`
- Modify: `packages/api/src/services/ai-chat/tools/index.ts` (register in `createAllTools`, next to the financial statement tools; always available)
- Modify: `packages/api/src/services/ai-chat/prompt-fragments.ts` (the "Current result (year to date)" line)
- Modify: `packages/api/src/services/ai-chat/tools/financial-statement.tools.ts` (`get_current_result` description)
- Modify: `packages/api/src/services/ai-chat/tools/financial.tool.ts` (description)
- Modify: `packages/api/src/services/ai-memory/memory-extraction.service.ts:55` (map `estimate_year_result: 'financial'`)
- Test: `packages/api/src/services/ai-chat/__tests__/year-result.tool.test.ts`

**Interfaces:**
- Consumes: `YearResultService.estimate`, `YearResult` (Task 1); `getFinancialStatementTranslations(locale).interimHowTo` (existing export steps).
- Produces: `createEstimateYearResultTool(service: Pick<YearResultService,'estimate'>, userId: string, locale: Locale, now?: () => Date): StructuredToolInterface`, name `estimate_year_result`, schema `{ year?: number | null }` (default: current Warsaw year via existing `warsawToday`); `formatYearResult(r: YearResult, howTo: string): string`.

- [ ] **Step 1: Write the failing tests** for `formatYearResult` and the tool:
  - rzis: contains `Source: interim RZiS from wFirma (as of 2026-12-12)`, `Confidence: exact (accounting result)`, net result `12 000,00 PLN`; does not contain the export steps.
  - kpir: `Source: wFirma KPiR`, `Confidence: exact for KPiR taxpayers (tax result, not the accounting result)`, contains `howTo`.
  - documents: `Confidence: estimate`, `not the accounting result`, `payroll, depreciation, ZUS`.
  - own_data with ksef only: `Confidence: rough`, `gross`, `Missing: business account expenses (AI Budget not connected)`.
  - none: `Ask the user for their approximate revenue and costs`, contains `howTo`.
  - every level: matches `/never (say|report).*(unpaid)/i` is present except rzis; `unavailable: ['kpir']` renders `Unavailable right now: wFirma KPiR`.
  - tool invoke with no year uses `2026` when `now` = `2026-12-13T10:00:00Z`; a thrown `estimate` returns a string starting `Error:`.

- [ ] **Step 2: Run** `npx jest src/services/ai-chat/__tests__/year-result.tool.test.ts` → FAIL.

- [ ] **Step 3: Implement** the tool and formatter. Description: `THE tool for "how much did I earn this year", "profit", "wynik", "ile zarobiłem", "сколько я заработал", "am I in profit". Picks the best source itself (interim RZiS, wFirma KPiR, wFirma documents, KSeF and the AI Budget business account) and labels how exact it is. Always repeat the source and confidence; never present an estimate as the accounting result.`

- [ ] **Step 4: Update routing texts.** Prompt fragment line: earnings/profit questions → `estimate_year_result`; drop the AIA-142 fallback wording. `get_current_result` description: "for explicit RZiS questions; for 'how much did I earn' use estimate_year_result". `get_financial_summary` description: "for explicit sales/expense totals; for earnings use estimate_year_result".

- [ ] **Step 5: Register** in `createAllTools` (import `yearResultService` from `../../year-result/year-result.instance`) and the memory-extraction map.

- [ ] **Step 6: Run** `npx jest` and `npx tsc --noEmit -p .` in `packages/api` → all pass / clean. Existing `financial-statement.tools.test.ts` no-RZiS assertions from AIA-142 are not on this branch (branch from `origin/development`).

- [ ] **Step 7: Commit** `git commit -m "feat(api): estimate_year_result tool routes earnings questions through the orchestrator"`

### Task 4: Ship

- [ ] Close PR #194 with comment "Superseded by the year result orchestrator (AIA-143)"; close issue #193 as not planned with a link.
- [ ] Create issue `AIA-143 Year result orchestrator for 'how much did I earn this year'` (labels `enhancement`, `priority:p1`, assignee `micode-ai`) and issue `AIA-144 Sync incomes from the AI Budget business account` (`enhancement`, `priority:p3`) as follow-up.
- [ ] Push branch, open PR to `development` with `Closes #<AIA-143 issue>`, add `PR: #N` to the issue.
- [ ] Update `CLAUDE.md` Key Services with one line for `YearResultService` (`services/year-result/`).
