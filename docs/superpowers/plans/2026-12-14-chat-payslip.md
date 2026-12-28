# Chat payslip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "send me my payslip" in the AI chat returns the payslip PDF: a download button on the web, a document in a private Telegram chat.

**Architecture:** A per-run `get_payslip` tool resolves record ids through a pure-ish lookup over `resolveHrAccess`
scopes and writes attachment references (ids + periods only) into a collector; the runner returns them, the
chat service stores them in `assistantMessage.metadata.payslips`; web renders `PdfButton`s on the existing PDF
routes, Telegram renders the PDFs through `HRService` and sends them only in a private chat. In a non-private
audience the tool refuses before any lookup.

**Tech Stack:** Express/TypeScript/Prisma, LangChain `tool`, Telegraf, Next.js 15/React 19, Jest.

**Spec:** `docs/superpowers/specs/2026-12-14-chat-payslip-design.md`

## Global Constraints

- No amounts, PESEL or bank accounts in tool text, assistant text, message metadata or logs; logs carry tool name, counts, error kind only.
- Every HR read goes through `resolveHrAccess`; not visible = not found, never a hint that a person exists.
- Telegram files only when `ctx.chat.type === 'private'`.
- An ambiguous name is asked back, never picked.
- Whole month: admin / JDG owner only (`isChecksAdmin`), scope `historyWhere` (unchanged).
- Tool / UI text localized en/pl/ru.
- Run API jest with `TZ=UTC`. Never `git add` stray files; `git checkout -- packages/web/tsconfig.tsbuildinfo` before commits; no attribution lines.

## Review Focus

1. An org admin's own personal (non-org) employee: payslip must download (today `single()` uses `historyWhere`, which is org-only for an admin) — test in Task 1.
2. A member naming a colleague of the organization → plain "not found", same text as a nonexistent name — test in Task 2.
3. Polish case/diacritics in names ("lukasz" vs "Łukasz") — test in Task 2.
4. Telegram group: no lookup, no name in the reply, no metadata — test in Task 3 and Task 5.
5. A member opening an admin's shared conversation clicks the button → "not available for your account", no crash — test in Task 6.

---

### Task 1: Payslip scope covers every card the caller can see, incl. former ones

**Files:**
- Modify: `packages/api/src/services/hr/hr-access.ts` (add `visibleHistoryWhere` to `HrAccess` and all three branches of `buildHrAccess`)
- Modify: `packages/api/src/services/hr/payslip/payslip.service.ts` (`single()` uses `visibleHistoryWhere`)
- Test: `packages/api/src/services/hr/__tests__/hr-access.test.ts` (or the existing access test file), `packages/api/src/services/hr/payslip/__tests__/payslip-scope.test.ts`

**Interfaces:**
- Produces: `HrAccess.visibleHistoryWhere: Prisma.EmployeeWhereInput` = `employeeWhere` without the `deletedAt` filter:
  personal mode `{ userId, organizationId: null }`; org admin `{ OR: [{ organizationId: orgId }, personal] }`;
  member `{ OR: [{ organizationId: orgId, linkedUserId: userId }, personal] }`.

- [ ] Step 1: tests — `buildHrAccess` returns the three shapes above; `single()` queries `employee: access.visibleHistoryWhere` (mock prisma, assert the `where`); an admin's personal record id resolves; month() still uses `historyWhere`.
- [ ] Step 2: run `cd packages/api && TZ=UTC npx jest hr-access payslip-scope` → FAIL (property missing).
- [ ] Step 3: implement; update any test helpers that build `HrAccess` literals (tsc will list them).
- [ ] Step 4: rerun → PASS; `npx tsc --noEmit -p packages/api` clean.
- [ ] Step 5: commit `fix(hr): payslip of a personal or former card downloads for whoever can see it`.

### Task 2: Payslip lookup

**Files:**
- Create: `packages/api/src/services/hr/payslip/lookup.ts`
- Modify: `packages/api/src/services/hr/hr.service.ts` (`findPayslips(userId, query)`)
- Test: `packages/api/src/services/hr/payslip/__tests__/lookup.test.ts`

**Interfaces:**
- Consumes: `HrAccess.visibleHistoryWhere` (Task 1), `isChecksAdmin` from `services/hr/checks/hr-checks.service`.
- Produces:
```ts
export type PayslipAttachment = { kind: 'record'; recordId: string; period: string } | { kind: 'month'; period: string };
export interface PayslipQuery { employee?: string; period?: string; wholeMonth?: boolean }
export type PayslipLookup =
  | { status: 'ok'; employeeName: string | null; period: string; attachments: PayslipAttachment[] }
  | { status: 'no_linked_card' }
  | { status: 'not_found' }
  | { status: 'ambiguous'; candidates: { name: string; former: boolean }[] }
  | { status: 'no_record'; period: string; latestPeriod: string | null }
  | { status: 'admin_only' }
  | { status: 'empty_month'; period: string };
export async function findPayslips(prisma: PrismaClient, access: HrAccess, query: PayslipQuery): Promise<PayslipLookup>;
// HRService.findPayslips(userId: string, query: PayslipQuery): Promise<PayslipLookup>
```

Rules (from the spec):
- `wholeMonth`: `!isChecksAdmin(access)` → `admin_only`; period = given or the latest `payrollRecord.period` with `employee: historyWhere`; none → `empty_month` (period = given or current Warsaw month via `warsawToday`); else `ok` with one `{kind:'month'}`, `employeeName: null`.
- No `employee`: card = first employee in `visibleHistoryWhere` with `linkedUserId: access.userId` (prefer `deletedAt: null`); none → `no_linked_card`.
- `employee`: candidates = employees in `visibleHistoryWhere` filtered by `access.canWrite(card)`; match = every whitespace token of the normalized query is a substring of normalized `"first last"` (normalize: lowercase, NFD, strip combining marks, `ł→l`); if >1 match and exactly one equals the normalized query as a whole name (either order) → that one; 0 → `not_found`; >1 → `ambiguous` (`former: deletedAt != null`).
- Period: given → records of the card in that period; none → `no_record` with `latestPeriod`. Not given → latest period of the card; none → `no_record` with `latestPeriod: null`, period = current Warsaw month.
- `ok`: one `{kind:'record'}` per record of the card in that period, ordered by `createdAt`; `employeeName` = `"first last"`.

- [ ] Step 1: tests (mock prisma) — own card ok; no linked card; member naming an org colleague → `not_found` (colleague not in `canWrite`); admin naming an org card ok; `"lukasz"` matches `Łukasz`; two `Anna` → `ambiguous` with `former` flag; exact full name breaks the tie; former card found; period with no record → `no_record` + latest; two records in a month → two attachments; `wholeMonth` member → `admin_only`; `wholeMonth` empty → `empty_month`.
- [ ] Step 2: run `TZ=UTC npx jest payslip/__tests__/lookup` → FAIL.
- [ ] Step 3: implement `lookup.ts` and `HRService.findPayslips`.
- [ ] Step 4: rerun → PASS.
- [ ] Step 5: commit `feat(hr): payslip lookup by own card, name or whole month`.

### Task 3: `get_payslip` tool and collector

**Files:**
- Create: `packages/api/src/services/ai-chat/tools/hr-payslip.tool.ts`
- Modify: `packages/api/src/i18n/locales/{en,pl,ru}.json` + the HR translations type in `packages/api/src/i18n/index.ts` (`payslipChat.*` keys)
- Test: `packages/api/src/services/ai-chat/tools/__tests__/hr-payslip.tool.test.ts`

**Interfaces:**
- Consumes: `HRService.findPayslips`, `PayslipAttachment` (Task 2).
- Produces:
```ts
export const PAYSLIP_TOOL_NAME = 'get_payslip';
export class PayslipCollector { add(a: PayslipAttachment): void; list(): PayslipAttachment[] } // de-duplicated by kind+id/period
export function createGetPayslipTool(hr: Pick<HRService, 'findPayslips'>, userId: string, locale: Locale,
  opts: { audiencePrivate: boolean; collector: PayslipCollector }): StructuredToolInterface;
```
- Schema: `employee?: string` ("employee name in the nominative, only when the user names someone else"), `period?: string` (`/^\d{4}-(0[1-9]|1[0-2])$/`), `wholeMonth?: boolean`.
- Description: send the user's payslip PDF (or an employee's / the whole month for an admin); the file is attached by the app, never repeat figures.
- Text per status (no figures): ok → "Payslip of {name} for {period} — the file is attached." / own: "Your payslip for {period} — the file is attached." / month: "All payslips for {period} — the file is attached."; no_linked_card; not_found; ambiguous (list names, "(former)", ask which); no_record ("No payslip for {period}; the latest is {latest}."); admin_only (existing `hrAccessErrorText` text); empty_month.
- `audiencePrivate === false` → returns `payslipChat.privateOnly` ("I send payslips only in a private chat with the bot.") without calling `findPayslips`.
- Errors → `hrAccessErrorText` or `errorFetch`; log `{ error: name }` only.

- [ ] Step 1: tests — ok adds attachments and the text has no digits except the period; group → privateOnly text and `findPayslips` not called, collector empty; ambiguous adds nothing; duplicate calls de-duplicate; pl/ru texts exist (key parity).
- [ ] Step 2: run → FAIL.
- [ ] Step 3: implement.
- [ ] Step 4: run → PASS.
- [ ] Step 5: commit `feat(ai-chat): get_payslip tool`.

### Task 4: Runner and chat service carry the attachments

**Files:**
- Modify: `packages/api/src/services/ai-chat/langgraph-agent-runner.ts` (option `audiencePrivate?: boolean` default `true`; build the tool with a fresh collector when `hrService` exists; result `payslips: PayslipAttachment[]`)
- Modify: `packages/api/src/services/ai-chat/ai-chat.service.ts` (pass `audiencePrivate: options?.aiBudgetCompanyOnly !== true`; `metadata.payslips` when non-empty; return it)
- Modify: `packages/api/src/types/ai-chat.types.ts` (`MessageMetadata.payslips?: PayslipAttachment[]`)
- Test: existing runner/service test files (add cases)

- [ ] Step 1: tests — runner result contains the collector's list; service writes `metadata.payslips` only when non-empty; Telegram-group option makes the tool get `audiencePrivate: false`.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS; tsc clean.
- [ ] Step 5: commit `feat(ai-chat): payslip attachments in message metadata`.

### Task 5: Telegram sends the PDFs in a private chat

**Files:**
- Modify: `packages/api/src/services/telegram-bot/ai-chat-router.ts` (optional dep `payslips?: Pick<HRService, 'downloadPayslip' | 'downloadMonthPayslips'>`)
- Modify: `packages/api/src/services/telegram-bot/telegram-bot.service.ts` (pass `hrService`)
- Modify: API i18n (`payslipChat.sendFailed`)
- Test: `packages/api/src/services/telegram-bot/__tests__/ai-chat-router-payslips.test.ts`

- [ ] Step 1: tests — private chat with two attachments → two `replyWithDocument({ source: buffer, filename })` after the text; group chat → none; a render error → one localized failure line, logger called without the message; no metadata → nothing.
- [ ] Step 2: FAIL. Step 3: implement (locale from the result if available, else `pl`). Step 4: PASS.
- [ ] Step 5: commit `feat(telegram): send payslip PDFs in a private chat`.

### Task 6: Web buttons under the answer

**Files:**
- Create: `packages/web/src/components/chat/ChatPayslips.tsx`
- Modify: `packages/web/src/hooks/useChat.ts` (metadata type), `packages/web/src/components/chat/MessageBubble.tsx`, `MessageBubble.stories.tsx` (story with payslips), `packages/web/src/i18n/locales/{en,pl,ru}.json` (`chat.payslips.record` "Payslip {period} (PDF)", `chat.payslips.month` "All payslips {period} (PDF)", `chat.payslips.unavailable`, `chat.payslips.failed`)
- Test: `packages/web/src/components/chat/__tests__/ChatPayslips.test.tsx`

**Interfaces:** reuse `PdfButton`, `payslipFileName`, `H.PAYSLIP`, `H.PAYSLIPS_MONTH`; month file name `paski-{period}.pdf`.

- [ ] Step 1: tests — one button per entry with the right path; a 404/403 error shows `unavailable`, other errors `failed`; nothing rendered for user messages or without metadata.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: PASS; web tsc + eslint clean.
- [ ] Step 5: commit `feat(web): payslip download buttons in chat`.

### Task 7: Docs

- Modify: `CLAUDE.md` (HR payslip line: chat `get_payslip`, metadata only ids, Telegram private only), `CHANGELOG.md` (Unreleased → Added; Fixed for Task 1), `docs/` HR page if one exists.
- [ ] Commit `docs(hr): chat payslip`.
