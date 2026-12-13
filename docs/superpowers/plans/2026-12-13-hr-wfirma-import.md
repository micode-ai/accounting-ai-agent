# HR wFirma Import/Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import wFirma's employees, contracts ("Umowy") and payroll ("Pozycje") exports into the HR module, and export employees back in wFirma's format, through REST, the web chat attachment and Telegram.

**Architecture:** A pure parsing layer (`services/hr/wfirma-import/parse.ts`) turns a file into typed rows by header names; a pure matcher picks the card for a name; `HrImportService` applies rows inside the caller's HR access scope and records an `HrImport` row (applied or held for confirmation). Payroll readers learn that `source = wfirma` rows have unknown tax/ZUS components (null).

**Tech Stack:** Express, Prisma/PostgreSQL, exceljs (already a dependency), Jest, Telegraf, Next.js 15.

**Spec:** `docs/superpowers/specs/2026-12-13-hr-wfirma-import-design.md` (Step 1 only).

## Global Constraints

- Every import, confirm and export is admin-only: `access.canCreate` false → `HrAdminOnlyError` (`hr_admin_only`, 403).
- Everything created by an import uses `access.createData` (organization, or personal scope without one).
- Files are parsed in memory and never stored or logged; logs carry counts only, never names, PESEL or amounts. `pendingRows` holds name, kind, contract number, period and amounts only, never PESEL.
- wFirma wins: a wFirma payroll row replaces a `calculated` record of the same employee and period; imported records are read-only except paid marking and the contract PIT-2 flag.
- Never invent tax or ZUS: missing columns → null, shown as "not in the file".
- Ambiguous names are never guessed (two or more matching cards → held).
- Upload limit 5 MB, `.xlsx` or `.csv`.
- Header matching: trim, lowercase, strip diacritics, collapse spaces; column order is irrelevant.
- Do not run `prisma format` (it realigns ~250 lines); edit `schema.prisma` by hand.
- Files are CRLF; keep line endings.
- Test data is fictional (e.g. "Kowalski Jan", PESEL `44051401359`); never use the owner's real export.
- API i18n keys go in `src/i18n/locales/{en,pl,ru}.json` under `hr`.

## Review Focus

1. A payroll file whose `Lista płac` is empty or malformed → period falls back to the month of `Data wypłaty`; a row with neither is skipped with reason `no_period`, never stored as `NaN-NaN`.
2. Re-importing the same payroll file twice → second import reports every row `unchanged` and writes nothing (idempotent), including when the admin marked a row paid in between.
3. A member (non-admin) attaching an HR file in chat or Telegram → localized "admin only" message, nothing written, no `HrImport` row.
4. A file that is neither HR nor a statement (random `.xlsx`) → `not_hr_file` on REST; the web chat falls back to the statement upload, whose own error is shown; Telegram replies with a "file not recognized" text.
5. `savePayrollRecord` (our calculator) for an employee/period that already has a wFirma record → refused with `hr_wfirma_record`, not a second record for the same month.

---

### Task 1: Data model and null-aware payroll readers

**Files:**
- Modify: `packages/api/prisma/schema.prisma` (models `Employee`, `EmploymentContract`, `PayrollRecord`; new enums and `HrImport`)
- Create: `packages/api/prisma/migrations/20261214100000_hr_wfirma_import/migration.sql`
- Modify: `packages/api/src/services/hr/payroll.service.ts` (`savePayrollRecord`, `getYtd`)
- Modify: `packages/api/src/services/ai-chat/formatters/hr.formatter.ts` (`formatPayrollRecords`)
- Modify: `packages/api/src/i18n/locales/{en,pl,ru}.json` (`hr.notInFile`, `hr.sourceWfirma`, `hr.taxShort`, `hr.zusShort`)
- Test: `packages/api/src/services/hr/__tests__/payroll.service.test.ts`, `packages/api/src/services/ai-chat/__tests__/hr-payroll-format.test.ts` (new)

**Interfaces:**
- Produces (Prisma):
  - `enum RecordSource { calculated wfirma }`, `enum ContractSource { manual wfirma }`, `enum HrImportKind { employees contracts payroll }`, `enum HrImportStatus { applied needs_confirmation }`.
  - `Employee.externalSource String?` (`'wfirma'` or null).
  - `EmploymentContract.externalNumber String?`, `source ContractSource @default(manual)`, `agreedNet Decimal? @db.Decimal(12,2)`; `@@index([employeeId, externalNumber])`.
  - `PayrollRecord.source RecordSource @default(calculated)`, `externalList String @default("")` (empty for calculated records, so the unique key keeps one calculated record per employee/contract/period — Postgres treats NULLs as distinct, which is why this is not nullable), `paidAmount Decimal?`, `remainingAmount Decimal?`, `zusEmployeeTotal Decimal?`, `zusEmployerTotal Decimal?`; `taxBase`, `incomeTax` and the nine ZUS component columns become nullable (keep `@default(0)`); unique key becomes `@@unique([employeeId, contractId, period, externalList])`.
  - `model HrImport { id uuid; userId uuid? (creator, SetNull); organizationId uuid? (SetNull); kind HrImportKind; fileName String?; status HrImportStatus; summary Json; pendingRows Json?; createdAt; updatedAt; @@index([organizationId, createdAt]); @@index([userId, createdAt]); @@map("hr_imports") }` with back-relations on `User` (`hrImports`) and `Organization` (`hrImports`).

- [ ] **Step 1: Write the failing tests**

```ts
// hr-payroll-format.test.ts
it('shows "not in the file" for an imported record without tax and ZUS', () => {
  const out = formatPayrollRecords([rec({ source: 'wfirma', incomeTax: null, zusEmployeeTotal: null })], 'en');
  expect(out).toContain('not in the file');
  expect(out).toContain('wFirma');
});
it('shows tax and employee ZUS totals for an imported record that has them', () => {
  const out = formatPayrollRecords([rec({ source: 'wfirma', incomeTax: d(801), zusEmployeeTotal: d(623.18) })], 'en');
  expect(out).toContain('801.00'); expect(out).toContain('623.18');
});
it('sums ZUS components for a calculated record', () => { /* zusEmerytalne 100 + zusZdrowotne 50 → '150.00' in the ZUS column */ });

// payroll.service.test.ts
it('getYtd tax base counts a wfirma row without taxBase as gross minus employee ZUS total', async () => {
  // aggregate mocks: calculated rows taxBase sum 1000; wfirma rows: gross 6924.18, zusEmployeeTotal 623.18, taxBase null
  // expect calculatePayroll to pass ytd.taxBase === 1000 + 6301.00 to the calculator
});
it('savePayrollRecord refuses when a wfirma record exists for the employee and period', async () => {
  // prisma.payrollRecord.findFirst({ where: { employeeId, period, source: 'wfirma' } }) → { id: 'w1' }
  await expect(service.savePayrollRecord(access, 'c1', '2026-12')).rejects.toMatchObject({ code: 'hr_wfirma_record' });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd packages/api && npx jest src/services/ai-chat/__tests__/hr-payroll-format.test.ts src/services/hr/__tests__/payroll.service.test.ts`
Expected: FAIL (no `source`/`zusEmployeeTotal` handling, no `hr_wfirma_record`).

- [ ] **Step 3: Schema and migration**

Edit the schema by hand as in Interfaces. Write the migration SQL by hand: create the four enums, add columns, `ALTER COLUMN ... DROP NOT NULL` for the eleven tax/ZUS columns, drop the old unique index `payroll_records_employeeId_contractId_period_key` and create `payroll_records_employeeId_contractId_period_externalList_key`, create `hr_imports` with FKs `ON DELETE SET NULL`. Verify with `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url postgresql://postgres:postgres@localhost:55432/shadow` against a throwaway `postgres:16-alpine` on port 55432; only the known drifts (org_prompt_shortcuts FK, organizations.id / telegram_links.id defaults) may remain. Then `npm run prisma:generate`.

- [ ] **Step 4: Code**

- `HrWfirmaRecordError extends Error` with `code = 'hr_wfirma_record'` in `services/hr/hr-access.ts` (next to `HrAdminOnlyError`).
- `savePayrollRecord`: before calculating, refuse if a `source: 'wfirma'` record exists for `contract.employeeId` + `period`.
- `getYtd`: tax base = sum of `taxBase` over calculated employment rows + for `wfirma` employment rows with null `taxBase`: `gross − (zusEmployeeTotal ?? 0)`. Do it with a second `findMany` over wfirma rows (select gross, zusEmployeeTotal, taxBase); ZUS-cap income keeps summing `grossAmount` over all sources.
- `formatPayrollRecords`: add columns Tax and ZUS (employee). For `source = 'wfirma'`: tax = `incomeTax`, ZUS = `zusEmployeeTotal`, each null → `t.notInFile`; append ` (wFirma)` (`t.sourceWfirma`) to the period. For calculated: ZUS = sum of the four employee components.
- i18n: `notInFile` en "not in the file" / pl "brak w pliku" / ru "нет в файле"; `sourceWfirma` "wFirma" in all three; `taxShort` en "Tax"/pl "Podatek"/ru "Налог"; `zusShort` en "Employee ZUS"/pl "ZUS pracownika"/ru "ZUS работника".
- Fix any `tsc` fallout from the nullable columns (`hr.formatter.ts` calculation view, `hr-payroll.tools.ts`, `types/hr.types.ts`): null → treat via `?? 0` only for calculated records.

- [ ] **Step 5: Run tests and typecheck**

Run: `cd packages/api && npx jest src/services/ai-chat/__tests__/hr-payroll-format.test.ts src/services/hr && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 6: Commit**

`git commit -m "feat(api): HR data model for wFirma imports; null-aware payroll readers"`

---

### Task 2: File parsing

**Files:**
- Create: `packages/api/src/services/hr/wfirma-import/parse.ts`, `packages/api/src/services/hr/wfirma-import/types.ts`
- Test: `packages/api/src/services/hr/wfirma-import/__tests__/parse.test.ts`, helper `__tests__/fixtures.ts` (builds xlsx buffers with exceljs from header + rows arrays; fictional data)

**Interfaces:**
- Produces (`types.ts`):
  - `type HrFileKind = 'employees' | 'contracts' | 'payroll'`
  - `interface EmployeeRow { firstName: string; lastName: string; pesel: string | null; dateOfBirth: Date | null; email: string | null; phone: string | null; bankAccount: string | null; taxOffice: string | null; street: string | null; zip: string | null; city: string | null }` (`street` = `Ulica` + `Nr domu` + `/Nr lokalu` when present)
  - `interface ContractRow { number: string; person: string; kindLabel: string; from: Date | null; to: Date | null; net: number | null; gross: number | null; cost: number | null }`
  - `interface PayrollRow { person: string; paidDate: Date | null; list: string; contractNumber: string; period: string | null; paid: number | null; remaining: number | null; net: number; gross: number; cost: number; bonus: number | null; tax: number | null; zusEmployee: number | null; zusEmployer: number | null }`
  - `type ParsedHrFile = { kind: 'employees'; rows: EmployeeRow[] } | { kind: 'contracts'; rows: ContractRow[] } | { kind: 'payroll'; rows: PayrollRow[]; hasTax: boolean; hasZus: boolean }`
  - `class HrFileError extends Error { code: 'not_hr_file' | 'invalid_file' }`
- Produces (`parse.ts`): `parseHrFile(buffer: Buffer, fileName: string): Promise<ParsedHrFile>` (throws `HrFileError`), `normalizeHeader(s: string): string`, `periodFromList(list: string): string | null`, `normalizeContractNumber(s: string): string`.

Header sets (after `normalizeHeader`): employees needs `pesel`, `imie`, `nazwisko`; payroll needs `pracownik`, `lista plac`, `brutto`, `wyplata`; contracts needs `numer umowy`, `rodzaj`. Payroll optional: `podatek`, `zus pracownika`, `zus platnika`, `premia`, `zaplacono`, `pozostalo`. `.csv`: parse with exceljs `wb.csv.read` (auto `;` or `,` delimiter by counting in the first line), numbers with comma decimals accepted.

- [ ] **Step 1: Write the failing tests**

```ts
it('detects an employees export by headers regardless of column order', ...)          // kind 'employees', pesel '44051401359'
it('detects payroll and maps Wypłata→net, Brutto→gross, Koszt→cost', ...)
it('payroll without Podatek/ZUS columns has hasTax=false, tax=null, zusEmployee=null', ...)
it('payroll with Podatek and ZUS Pracownika columns fills tax and zusEmployee', ...)   // 801, 623.18
it('skips a totals row without Pracownik', ...)
it('period comes from Lista płac "1/12/2026" → "2026-12"', ...)
it('period falls back to the month of Data wypłaty when Lista płac is malformed', ...)  // 'x' + 2026-03-31 → '2026-03'
it('period is null when both are missing', ...)
it('detects contracts and keeps Rodzaj label and dates', ...)                          // 'umowa organu zarządzającego'
it('payroll and contracts are told apart although both files are named Tabela_*.xlsx', ...)
it('parses a semicolon CSV with comma decimals', ...)
it('throws not_hr_file for an xlsx with unrelated headers', ...)
it('throws invalid_file for bytes that are not a spreadsheet', ...)
it('normalizeContractNumber collapses spaces: " OZ  21/2026 " → "OZ 21/2026"', ...)
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/api && npx jest src/services/hr/wfirma-import/__tests__/parse.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `parse.ts` and `types.ts`**

- [ ] **Step 4: Run to verify pass**

Same command. Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(api): parse wFirma HR exports (employees, contracts, payroll)"`

---

### Task 3: Name matching

**Files:**
- Create: `packages/api/src/services/hr/wfirma-import/match.ts`
- Test: `packages/api/src/services/hr/wfirma-import/__tests__/match.test.ts`

**Interfaces:**
- Produces: `normalizeName(s: string): string` (lowercase, strip diacritics, collapse spaces, sort words — so "Kowalski Jan" and "Jan Kowalski" are equal); `type MatchResult = { kind: 'one'; employeeId: string } | { kind: 'none' } | { kind: 'many'; employeeIds: string[] }`; `matchByName(name: string, cards: { id: string; firstName: string; lastName: string }[]): MatchResult`; `contractTypeFromLabel(label: string): PaymentType | null` (umowa o pracę → employment, umowa zlecenie → mandate_contract, umowa o dzieło → work_contract, umowa organu zarządzającego → board_resolution, dywidenda → dividend, anything else incl. kontrakt menedżerski → null).

- [ ] **Step 1: Failing tests**

```ts
it('matches "Kowalski Jan" to card Jan Kowalski', ...)                 // one
it('matches ignoring diacritics: "Wiśniewska Zofia" ↔ "Wisniewska Zofia"', ...)
it('returns many for two cards with the same name', ...)
it('returns none when no card matches', ...)
it('a two-part surname "Nowak-Kowalska Anna" matches only the exact card', ...)
it('contractTypeFromLabel maps the five labels and returns null for kontrakt menedżerski', ...)
```

- [ ] **Step 2: Run, expect FAIL** — `npx jest src/services/hr/wfirma-import/__tests__/match.test.ts`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** — `git commit -m "feat(api): name matching and contract type mapping for wFirma imports"`

---

### Task 4: Import service — employees and contracts

**Files:**
- Create: `packages/api/src/services/hr/wfirma-import/hr-import.service.ts`
- Test: `packages/api/src/services/hr/wfirma-import/__tests__/hr-import.employees.test.ts`, `__tests__/hr-import.contracts.test.ts`

**Interfaces:**
- Consumes: `parseHrFile`, `matchByName`, `contractTypeFromLabel`, `normalizeContractNumber` (Tasks 2–3); `HrAccess` (`employeeWhere`, `canCreate`, `createData`).
- Produces:
  - `interface ImportSummary { created: number; updated: number; unchanged: number; replacedCalculated: number; linkedContracts: number; skipped: { reason: SkipReason; count: number }[]; held: number; missingTaxZus: boolean }`
  - `type SkipReason = 'unsupported_contract_type' | 'no_period' | 'no_person' | 'unknown_contract_type'`
  - `interface PendingRow { index: number; kind: HrFileKind; name: string; reason: 'unknown_person' | 'ambiguous'; candidates?: { employeeId: string; name: string }[]; data: ContractRow | PayrollRow | Omit<EmployeeRow, 'pesel'> & { hasPesel: boolean } }`
  - `interface ImportResult { importId: string; kind: HrFileKind; status: 'applied' | 'needs_confirmation'; summary: ImportSummary; pending: PendingRow[] }`
  - `class HrImportService { constructor(prisma: PrismaClient); importFile(access: HrAccess, buffer: Buffer, fileName: string): Promise<ImportResult> }`

Rules (from the spec):
- `isFirstImport` = no card in `access.employeeWhere` with `externalSource = 'wfirma'`.
- Employees: match by PESEL in scope → update fields present in the file (empty cells do not erase), set `externalSource = 'wfirma'`; no PESEL match → `matchByName` restricted to cards with null PESEL: one → fill PESEL and fields; many → held `ambiguous`; none → create if first import, else held `unknown_person`. Held employee rows keep their parsed row in memory only for this request; `pendingRows` stores `hasPesel` instead of PESEL, and confirming a held employee row requires re-uploading the file (document this in the confirm error text `hr_reupload_needed`).
- Contracts: person via `matchByName` over cards in scope (none/many as above); type null → skipped `unsupported_contract_type`; existing contract with same `externalNumber` for that employee → update dates/gross/net (count changed vs unchanged); else exactly one active `manual` contract of the same type with null `externalNumber` → attach number, set `source = wfirma` (`linkedContracts++`); else create (`status` active if today within from..to else terminated, `pit2Filed: false`, `baseSalaryGross` = gross, `agreedNet` = net, `source: wfirma`).
- `HrImport` row created with `...access.createData`, `status` = `needs_confirmation` when `pending.length > 0`.
- All writes for one import in one `prisma.$transaction`.

- [ ] **Step 1: Failing tests** (mock Prisma as in `payroll.service.test.ts`; `access` from `buildHrAccess`)

```ts
it('refuses a member with hr_admin_only and writes nothing', ...)
it('first import creates cards with externalSource wfirma', ...)
it('second import updates a card matched by PESEL without erasing fields missing in the file', ...)
it('second import holds an unknown person as needs_confirmation and pendingRows has no PESEL', ...)
it('fills PESEL on a card created from payroll when exactly one name matches', ...)
it('holds an employee row as ambiguous when two cards without PESEL share the name', ...)
it('creates an imported contract with pit2Filed false and source wfirma', ...)
it('attaches the number to the single active manual contract of the same type', ...)   // linkedContracts 1
it('skips kontrakt menedżerski with reason unsupported_contract_type', ...)
it('re-importing the same contracts reports unchanged and updates nothing', ...)
it('logs counts only (logger calls contain no names or PESEL)', ...)
```

- [ ] **Step 2: Run, expect FAIL** — `npx jest src/services/hr/wfirma-import/__tests__/hr-import`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** — `git commit -m "feat(api): import wFirma employees and contracts"`

---

### Task 5: Import service — payroll, confirmation, list

**Files:**
- Modify: `packages/api/src/services/hr/wfirma-import/hr-import.service.ts`
- Create: `packages/api/src/services/hr/wfirma-import/hr-import.instance.ts`
- Test: `packages/api/src/services/hr/wfirma-import/__tests__/hr-import.payroll.test.ts`, `__tests__/hr-import.confirm.test.ts`

**Interfaces:**
- Produces: `HrImportService.confirm(access: HrAccess, importId: string, payload: ConfirmPayload): Promise<ImportResult>`; `HrImportService.list(access: HrAccess, limit = 10): Promise<{ id; kind; status; fileName; summary; pendingCount; createdAt }[]>`; `interface ConfirmPayload { assign?: { index: number; employeeId: string }[]; create?: number[]; skip?: number[] }` (indexes refer to `PendingRow.index`); `export const hrImportService` singleton.
- Errors: `HrImportError extends Error { code: 'hr_import_not_found' | 'hr_import_not_pending' | 'hr_reupload_needed' | 'hr_invalid_assignment' }`.

Payroll rules:
- Person via `matchByName` (none: create card only on first import, else held; many: held).
- Contract by `normalizeContractNumber(row.contractNumber)` for that employee; missing → create from the row: type `board_resolution` when the number starts with `OZ`, else skipped `unknown_contract_type`; `baseSalaryGross` = row gross, `source: wfirma`, `pit2Filed: false`, dates = first/last day of the period.
- `period` null → skipped `no_period`.
- Delete `source = calculated` records of that employee and period (`replacedCalculated += n`).
- Upsert by `(employeeId, contractId, period, externalList = row.list)`: new → create with `source: wfirma`, `grossAmount`, `netAmount`, `totalEmployerCost`, `bonuses = bonus ?? 0`, `incomeTax = tax`, `zusEmployeeTotal`, `zusEmployerTotal`, `paidAmount`, `remainingAmount`, tax/ZUS components null; existing with any amount different → update amounts (`updated`); equal → `unchanged`. Paid: set `paidAt = paidDate` only when `remaining === 0 && paid > 0 && existing.paidAt == null`; never clear it; paid fields are not compared.
- `summary.missingTaxZus = !hasTax || !hasZus`.
- Confirm: only the import's own scope (`organizationId`/`userId` like `historyWhere`), status must be `needs_confirmation`; `assign` → employeeId must be visible in `access.employeeWhere` else `hr_invalid_assignment`; `create` → creates the card (employee rows → `hr_reupload_needed`); `skip` → drop. Apply payroll/contract rows with the same rules as above; when no pending rows remain set status `applied`; merge counts into `summary`.

- [ ] **Step 1: Failing tests**

```ts
it('imports a payroll row: wfirma source, net 5500, gross 6924.18, cost 6924.18, null tax when no columns', ...)
it('stores tax 801 and employee ZUS 623.18 when the columns exist', ...)
it('replaces our calculated record for the same employee and period', ...)            // replacedCalculated 1
it('keeps two lists of the same month as two records', ...)                            // externalList '1/12/2026' and '2/12/2026'
it('second identical import is all unchanged and writes nothing', ...)
it('does not clear a paid mark when the file shows a remaining balance', ...)
it('sets paidAt from Data wypłaty when Pozostało is 0', ...)
it('creates a board contract from an OZ number it does not know', ...)
it('skips a row with an unknown non-OZ contract number as unknown_contract_type', ...)
it('skips a row without period as no_period', ...)
it('holds an ambiguous payroll row with candidates', ...)
it('confirm assigns a held row to the chosen card and marks the import applied', ...)
it('confirm rejects an employeeId outside the caller scope', ...)
it('confirm on an applied import throws hr_import_not_pending', ...)
it('list returns only imports of the caller scope', ...)
```

- [ ] **Step 2: Run, expect FAIL** — `npx jest src/services/hr/wfirma-import/__tests__/hr-import`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** — `git commit -m "feat(api): import wFirma payroll with confirmation of held rows"`

---

### Task 6: Read-only imported records

**Files:**
- Modify: `packages/api/src/services/hr/payroll.service.ts` (`deletePayrollRecord`), `packages/api/src/services/hr/contract.service.ts` (update, terminate)
- Test: `packages/api/src/services/hr/__tests__/hr-wfirma-readonly.test.ts`

**Interfaces:**
- Consumes: `HrWfirmaRecordError` (Task 1).

Rules: `deletePayrollRecord` on `source = wfirma` → `HrWfirmaRecordError`; contract update with `source = wfirma` → only `pit2Filed` (and `notes`) may change, any other field → `HrWfirmaRecordError`; terminate on a wfirma contract → `HrWfirmaRecordError`; `markPayrollPaid` stays allowed.

- [ ] **Step 1: Failing tests** — one per rule above, plus `markPayrollPaid works on a wfirma record`.
- [ ] **Step 2: Run, expect FAIL** — `npx jest src/services/hr/__tests__/hr-wfirma-readonly.test.ts`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS** (and `npx jest src/services/hr`)
- [ ] **Step 5: Commit** — `git commit -m "feat(api): records imported from wFirma are read-only"`

---

### Task 7: Export employees for wFirma

**Files:**
- Create: `packages/api/src/services/hr/wfirma-import/export.ts`
- Test: `packages/api/src/services/hr/wfirma-import/__tests__/export.test.ts`

**Interfaces:**
- Produces: `exportEmployeesCsv(access: HrAccess, prisma: PrismaClient): Promise<string>` (admin only → `HrAdminOnlyError`), `WFIRMA_EMPLOYEE_HEADERS: readonly string[]` (the 32 headers from the spec, in order).

CSV: UTF-8 with BOM (`﻿`), comma separator, CRLF rows, RFC 4180 quoting; fills Imię, Nazwisko, PESEL, Data urodzenia (`YYYY-MM-DD`), Adres e-mail, Numer telefonu, Numer rachunku bankowego, Urząd skarbowy, Ulica (our `street`), Kod pocztowy, Miasto; other columns empty. Only non-deleted cards in `access.employeeWhere`. Cell values starting with `=`, `+`, `-`, `@` are prefixed with `'` (CSV injection).

- [ ] **Step 1: Failing tests**

```ts
it('starts with a BOM and the 32 wFirma headers in order', ...)
it('writes one row per visible employee with PESEL and birth date', ...)
it('quotes values with commas and escapes quotes', ...)
it('neutralizes a value starting with "="', ...)
it('refuses a member with hr_admin_only', ...)
it('round-trips: parseHrFile on the exported CSV yields kind employees with the same PESEL', ...)
```

- [ ] **Step 2: Run, expect FAIL** — `npx jest src/services/hr/wfirma-import/__tests__/export.test.ts`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** — `git commit -m "feat(api): export employees in wFirma import format"`

---

### Task 8: REST endpoints

**Files:**
- Modify: `packages/api/src/routes/hr.routes.ts`
- Test: `packages/api/src/routes/__tests__/hr.routes.import.test.ts`

**Interfaces:**
- Consumes: `hrImportService` (Task 5), `exportEmployeesCsv` (Task 7), `resolveHrAccess`.
- Produces:
  - `POST /api/hr/import` (multipart `file`, ≤ 5 MB, `.xlsx`/`.csv`) → `200 { success: true, data: ImportResult }`
  - `GET /api/hr/imports` → `{ success: true, data: [...] }`
  - `POST /api/hr/imports/:id/confirm` (Zod `ConfirmPayload`: arrays of non-negative ints / `{index, employeeId uuid}`) → `{ success: true, data: ImportResult }`
  - `GET /api/hr/employees/export/wfirma` → `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="pracownicy_wfirma.csv"`
  - Error mapping (extend `hrAccessError`): `hr_admin_only` 403, `not_hr_file` 422, `invalid_file` 400, file too large 413 `file_too_large`, `hr_import_not_found` 404, `hr_import_not_pending` 409, `hr_reupload_needed` 409, `hr_invalid_assignment` 400, `hr_wfirma_record` 409.
- Register `/employees/export/wfirma` before `/employees/:id`. Rate limit the import route `{ windowMs: 60_000, max: 10 }`.

- [ ] **Step 1: Failing tests** (supertest, mocked services as in `hr.routes.access.test.ts`): import 200 with summary; member → 403; unrelated xlsx → 422 `not_hr_file`; 6 MB → 413; `.pdf` → 400 `invalid_file`; confirm bad payload → 400; confirm not pending → 409; export → CSV with BOM and attachment header; `/employees/export/wfirma` not captured by `/employees/:id`.
- [ ] **Step 2: Run, expect FAIL** — `npx jest src/routes/__tests__/hr.routes.import.test.ts`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS**
- [ ] **Step 5: Commit** — `git commit -m "feat(api): REST endpoints for wFirma HR import and export"`

---

### Task 9: Summary text and AI tools

**Files:**
- Create: `packages/api/src/services/hr/wfirma-import/summary-text.ts`, `packages/api/src/services/ai-chat/tools/hr-import.tools.ts`
- Modify: `packages/api/src/services/ai-chat/tools/hr.tools.ts` (re-export), `packages/api/src/services/ai-chat/tools/index.ts` (bind next to `createGetHRSummaryTool`), `packages/api/src/i18n/locales/{en,pl,ru}.json` (`hr.import.*`)
- Test: `packages/api/src/services/hr/wfirma-import/__tests__/summary-text.test.ts`, `packages/api/src/services/ai-chat/__tests__/hr-import-tools.test.ts`

**Interfaces:**
- Produces: `formatImportResult(result: ImportResult, locale: Locale): string` (markdown: kind, counts, skipped reasons, held people with candidates and their `index`, and when `missingTaxZus` the hint "add the Podatek / ZUS Pracownika / ZUS Płatnika columns in wFirma's Pozycje view and export again"); `createListHrImportsTool(service, userId, locale)` (`list_hr_imports`, no params); `createConfirmHrImportTool(service, userId, locale)` (`confirm_hr_import`, Zod `{ importId: uuid, assign?: {index:int, employeeId:uuid}[], create?: int[], skip?: int[] }`). Tools are built with `(tool as any)(fn, { name, description, schema })` and use `hrAccessErrorText` for `hr_admin_only`.

- [ ] **Step 1: Failing tests** — summary in pl/en/ru contains counts and the missing-columns hint only when `missingTaxZus`; held rows list names with indexes; `confirm_hr_import` calls `service.confirm` with the payload and returns the formatted result; member gets the localized admin-only text.
- [ ] **Step 2: Run, expect FAIL**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS** (and `npx tsc --noEmit`)
- [ ] **Step 5: Commit** — `git commit -m "feat(api): AI tools to list and confirm wFirma HR imports"`

---

### Task 10: Telegram documents and web chat attachment

**Files:**
- Create: `packages/api/src/services/telegram-bot/document-handler.ts`
- Modify: `packages/api/src/services/telegram-bot/telegram-bot.service.ts` (register `bot.on('document')` like the photo handler: rate limit, linked account, private chat only)
- Modify: `packages/web/src/lib/api/hr-import.ts` (new), `packages/web/src/components/chat/ChatContainer.tsx` (`handleStatementFile`), `packages/web/src/components/chat/ChatInput.tsx` (statement input `accept` adds `.csv`), `packages/web/src/i18n/{en,pl,ru}.json` (`hrImport.autoMessage`, `hrImport.error`)
- Test: `packages/api/src/services/telegram-bot/__tests__/document-handler.test.ts`, `packages/web/src/components/chat/__tests__/ChatContainer.hrImport.test.tsx`

**Interfaces:**
- Produces: `class DocumentHandler { constructor(deps: { hrImport: HrImportService; statements: FinancialStatementService; resolveAccess: (userId: string) => Promise<HrAccess> }); handleDocument(ctx: any, link: LinkedAccount): Promise<void> }`; web `uploadHrImport(file: File, locale: string): Promise<ImportResult>`.

Telegram rules: accept `.xlsx`, `.csv`, `.xml`, ≤ 5 MB (`document.file_size`), download via `ctx.telegram.getFileLink`; try HR import first; `not_hr_file` → statement upload (`uploadInterim` for `.xlsx`, `upload` for `.xml`); reply with `formatImportResult` (Telegram markdown via the existing converter) or a short statement confirmation; held rows: append "confirm in the HR section or ask me in chat"; member → localized admin-only text; unrecognized → localized "file not recognized".
Web rules: `.xlsx`/`.csv` → `uploadHrImport`; on 422 `not_hr_file` fall back to `uploadFinancialStatement` (existing flow); on success send `hrImport.autoMessage` (`{kind}`, `{importId}`) so the AI continues with `list_hr_imports`/`confirm_hr_import`.

- [ ] **Step 1: Failing tests** — Telegram: payroll xlsx → HR import called, reply contains counts; unrelated xlsx → statement upload called; > 5 MB → size message, no download; unlinked user → "/link"; group chat ignored; member (non-admin) → admin-only text and no import written; unrecognized xlsx (HR says not_hr_file, statement parse fails) → "file not recognized" reply. Web: xlsx → `uploadHrImport` then auto message; 422 → falls back to statement upload; other error → error banner.
- [ ] **Step 2: Run, expect FAIL** — `cd packages/api && npx jest src/services/telegram-bot/__tests__/document-handler.test.ts`; `cd packages/web && npx jest src/components/chat/__tests__/ChatContainer.hrImport.test.tsx`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run, expect PASS** (plus `npx tsc --noEmit` in both packages)
- [ ] **Step 5: Commit** — `git commit -m "feat: import wFirma HR files from Telegram and the web chat"`

---

### Task 11: Docs and help

**Files:**
- Modify: `docs/wiki/hr.md`, `docs/WFIRMA_INTEGRATION.md`, `CHANGELOG.md`, `CLAUDE.md` (HR line: wFirma import/export, wFirma wins, null = not in file), `docs/AI_AGENTS.md` (two tools)
- Modify: `packages/api/src/data/help-topics/{meta,en,pl,ru}.json` — new topic `hr-wfirma-import` (category `wfirma`), appended by text, not by `JSON.stringify`
- Test: existing help-topic tests (`npx jest help`) — topic count +1

Help topic content: how to export each file in wFirma (Kadry → Pracownicy with scheme "Eksport danych pracowników"; Kadry → Umowy; Kadry → Listy płac → Pozycje, whole year, with Podatek / ZUS Pracownika / ZUS Płatnika columns added via "Ustawienia kolumn"), where to upload (chat attachment, Telegram, HR section later), what "not in the file" means, that wFirma wins and imported rows are read-only, how held people are confirmed, export to wFirma.

- [ ] **Step 1: Update help topic files; run** `cd packages/api && npx jest src/data src/services/help` — expected: PASS with the new count.
- [ ] **Step 2: Update docs**
- [ ] **Step 3: Full suite** — `cd packages/api && npx jest --maxWorkers=2 > ../../.superpowers/jest-full.txt 2>&1; tail -5 ../../.superpowers/jest-full.txt`; `npx tsc --noEmit`; `npx eslint src --quiet`. Expected: all pass, 0 errors.
- [ ] **Step 4: Commit** — `git commit -m "docs: wFirma HR import and export"`
