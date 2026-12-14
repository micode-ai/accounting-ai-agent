# HR Payslip PDF Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Payroll records become Polish one-page A4 payslip PDFs. There are two downloads:
- a single payslip, available to an admin or to the employee themselves;
- a whole month, admin only.

The admin also enters the employer NIP that is printed on the payslips.

**Architecture:**
- A pure view model (`payslip/view.ts`) turns a payroll record plus employer data into labelled lines.
- A pdfkit renderer (`payslip/render.ts`) draws one page per view, using font lookup extracted from the KSeF invoice generator.
- `PayslipService` loads records through `resolveHrAccess`, decides whether to include the employer block, and owns the employer NIP setting (`Organization.nip`).
- The routes stream the PDF. The web app downloads it as a blob.

**Tech Stack:** Express, Prisma/PostgreSQL, pdfkit (already a dependency), Jest + supertest, Next.js 15 / React 19, React Query.

**Spec:** `docs/superpowers/specs/2026-12-14-hr-payslip-pdf-design.md`

## Global Constraints

- **Language.** The PDF is Polish only. UI labels around it are localized en/pl/ru.
- **No invented figures.**
  - A null figure prints `brak w pliku` on wFirma rows (`source = 'wfirma'`) and `—` on calculated rows, never `0,00 zł`.
  - wFirma rows never print ZUS components or health insurance separately.
- **Never on the payslip:** PESEL, bank account, address. Names never go in file names: use `pasek-<YYYY-MM>-<first 8 chars of record id>.pdf` and `paski-<YYYY-MM>.pdf`.
- **Logs** carry userId, record count and error names only. No names, no amounts.
- **Access.** Every read goes through `resolveHrAccess`:
  - not visible = 404;
  - the month file and the NIP edit are admin-only (`hr_admin_only` 403);
  - the employer block appears only when `access.canWrite(record.employee)`.
- **Amounts** use Polish format: `5 000,00 zł`, with a plain space as the thousands separator and a comma for decimals.
- **NIP** is stored as 10 digits. Validation weights are `6,5,7,2,3,4,5,6,7`, and the checksum is the sum mod 11, which must equal the 10th digit (a sum mod 11 of 10 is never valid). It is printed as `123-456-78-90`.
- **No new npm dependencies.**
- **Process rules:**
  - stage specific paths only, never the stray untracked files (`Group 45.svg`, `bash.exe.stackdump`, `docs/KSEF_GUIDE_RU.md`, `docs/marketing/`, `packages/api/scripts/verify-receipt-sql.ts`);
  - run `git checkout -- packages/web/tsconfig.tsbuildinfo` before commits;
  - commit messages carry no attribution lines.

## Review Focus

1. **A member asks for a colleague's record id.** The response must be 404, the same as a missing record. The test is in Task 4.
2. **A record of a deleted (soft-deleted) employee.** The admin can still download it, both singly and in the month file, because the access check uses `historyWhere`. The test is in Task 4.
3. **A wFirma row from a file without tax or ZUS columns** (`incomeTax`, `taxBase` and `zusEmployeeTotal` are all null). It renders `brak w pliku` and does not crash. The tests are in Tasks 1 and 2.
4. **Very long company or employee names.** Each payslip stays exactly one page, and a month file has as many pages as records. The test is in Task 2.
5. **Prisma `Decimal` values,** as they arrive from the DB, and not only plain numbers. They are formatted correctly. The test is in Task 1.

---

### Task 1: Payslip view model

**Files:**
- Create: `packages/api/src/services/hr/payslip/view.ts`, `packages/api/src/services/hr/payslip/nip.ts`
- Test: `packages/api/src/services/hr/payslip/__tests__/view.test.ts`, `packages/api/src/services/hr/payslip/__tests__/nip.test.ts`

**Interfaces:**
- Produces:
  - `type Money = number | string | { toString(): string } | null` (covers Prisma `Decimal`).
  - `interface PayslipRecord`:
    - id, period, source (`'calculated' | 'wfirma'`), externalList;
    - grossAmount, bonuses, deductions;
    - zusEmerytalne, zusRentowe, zusChorobowe, zusZdrowotne;
    - zusEmerytalneEmployer, zusRentoweEmployer, zusWypadkowe, zusFP, zusFGSP;
    - zusEmployeeTotal, zusEmployerTotal, taxBase, incomeTax;
    - netAmount, totalEmployerCost, paidAmount, remainingAmount (all `Money`);
    - `paidAt: Date | null`;
    - `employee: { firstName: string; lastName: string }`;
    - `contract: { type: 'employment'|'mandate_contract'|'work_contract'|'board_resolution'|'dividend' } | null`.
  - `interface Employer { name: string; nip: string | null }`.
  - `interface PayslipLine { label: string; value: string; indent?: boolean; bold?: boolean }`.
  - `interface PayslipView`:
    - `title: string`, `header: PayslipLine[]`, `body: PayslipLine[]`;
    - `employerCost: PayslipLine[] | null`;
    - `footer: string`.
  - `buildPayslipView(record: PayslipRecord, employer: Employer, opts: { includeEmployerCost: boolean; generatedAt: Date }): PayslipView`.
  - `formatPln(v: Money): string | null` (null when v is null).
  - `normalizeNip(input: string): string` (strips spaces and dashes), `isValidNip(nip: string): boolean`, `formatNip(nip: string): string`.

- [ ] **Step 1: Write the failing tests**

`nip.test.ts`:
- `isValidNip('5260250274')` is true.
- `isValidNip('5260250275')`, `isValidNip('123')` and `isValidNip('abcdefghij')` are false.
- `normalizeNip(' 526-025-02-74 ')` is `'5260250274'`.
- `formatNip('5260250274')` is `'526-025-02-74'`.

`view.test.ts`. Use a `calc()` builder for a calculated employment row and a `wf()` builder for a wFirma row.

- **`'calculated employment row lists ZUS components and health'`:**
  - title is `'Pasek wynagrodzeń'`;
  - the body labels contain, in order: `Wynagrodzenie brutto`, `Składki ZUS pracownika`, `emerytalne`, `rentowe`, `chorobowe`, `Składka zdrowotna`, `Podstawa opodatkowania`, `Zaliczka na PIT`, `Do wypłaty`;
  - `Do wypłaty` is bold;
  - the ZUS value equals `formatPln` of emerytalne + rentowe + chorobowe.
- **`'formats Polish amounts'`:** `formatPln(5000)` is `'5 000,00 zł'`, `formatPln(new Prisma.Decimal('1234567.5'))` is `'1 234 567,50 zł'`, and `formatPln(null)` is null.
- **`'bonuses and deductions are "w tym" lines under brutto'`:**
  - with bonuses 500 and deductions 100, there are indented lines `w tym premie` (`500,00 zł`) and `w tym obniżenie wynagrodzenia` (`100,00 zł`) right after brutto;
  - with both 0 there is neither.
- **`'wfirma row prints totals only and brak w pliku for nulls'`:**
  - `wf({ incomeTax: null, taxBase: null, zusEmployeeTotal: null })` has the line `Składki ZUS pracownika (wg listy płac)` with value `brak w pliku`;
  - `Zaliczka na PIT` and `Podstawa opodatkowania` are also `brak w pliku`;
  - there are no `emerytalne` or `Składka zdrowotna` lines;
  - no value equals `'0,00 zł'`.
- **`'calculated null prints a dash'`:** `calc({ taxBase: null })` gives `Podstawa opodatkowania` with value `—`.
- **`'source header line'`:**
  - a calculated row gives `Źródło: Naliczenie w systemie`;
  - `wf({ externalList: '1/11/2026' })` gives `Lista płac wFirma 1/11/2026`;
  - the header has `Okres` `11/2026` for period `2026-11` and `Wygenerowano` `14.12.2026` for generatedAt 2026-12-14.
- **`'titles per contract type'`:** mandate and work contracts give `Rozliczenie umowy`, board resolution gives `Wynagrodzenie z tytułu uchwały`, dividend gives `Dywidenda`, and a null contract gives `Pasek wynagrodzeń`.
- **`'employer NIP printed formatted, omitted when null'`:**
  - `{ name: 'Firma Testowa Sp. z o.o.', nip: '5260250274' }` gives a header line `NIP` `526-025-02-74`;
  - `nip: null` gives no `NIP` line.
- **`'calculated payout shows the date'`:**
  - `paidAt` 2026-12-10 gives `Wypłacono` `10.12.2026`;
  - null gives `Wypłata` `nie wypłacono`.
- **`'wfirma payout is a status without date'`:**
  - `paidAt` set gives `Wypłacono (wg listy płac)`;
  - `paidAmount` 1000 with `remainingAmount` 2600 gives `Wypłacono częściowo: 1 000,00 zł, pozostało: 2 600,00 zł`;
  - no payment gives `Nie wypłacono`;
  - no value contains a date pattern `\d{2}\.\d{2}\.\d{4}` except the `Wygenerowano` line.
- **`'employer cost only when included'`:**
  - `includeEmployerCost: false` gives `employerCost` null;
  - `true` on a calculated row gives labels `Koszt pracodawcy`, `ZUS pracodawcy` and `Łączny koszt` (ZUS = sum of the five employer components);
  - `true` on a wFirma row with `zusEmployerTotal` null gives ZUS pracodawcy `brak w pliku`.
- **`'no personal identifiers in the view'`:** a record object that also carries `pesel: '90010112345'` and `bankAccount: 'PL611090...'` (cast) produces a view whose JSON contains neither string.
- **`'footer names the source'`:** the footer starts with `Dokument wygenerowany w eKsięgowy AI na podstawie` and contains `listy płac wFirma` for a wFirma row and `naliczenia w systemie` for a calculated row.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/payslip --silent`
Expected: FAIL, because the modules do not exist yet.

- [ ] **Step 3: Implement `nip.ts` and `view.ts`**

- Read numbers with `Number(String(v))`.
- Write `formatPln` by hand: group the integer part in threes with plain spaces, use a comma for decimals and append ` zł`. Do not use `Intl`, because it emits narrow non-breaking spaces that differ by Node version.
- Header order: Pracodawca, NIP (optional), Pracownik, Okres, Umowa, Źródło, Wygenerowano.
- Contract labels: `employment` → `Umowa o pracę`, `mandate_contract` → `Umowa zlecenie`, `work_contract` → `Umowa o dzieło`, `board_resolution` → `Uchwała zarządu`, `dividend` → `Dywidenda`.

- [ ] **Step 4: Run to verify they pass**

Run: `cd packages/api && npx jest src/services/hr/payslip --silent`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/hr/payslip
git commit -m "feat(hr): payslip view model and NIP helpers"
```

---

### Task 2: PDF renderer with shared fonts

**Files:**
- Create: `packages/api/src/services/pdf/fonts.ts`, `packages/api/src/services/hr/payslip/render.ts`
- Modify: `packages/api/src/services/ksef/invoice-pdf-generator.ts` (use the shared fonts helper instead of its local `FONT_CANDIDATES`, `resolveFont` and font constants)
- Test: `packages/api/src/services/hr/payslip/__tests__/render.test.ts`

**Interfaces:**
- Consumes: `PayslipView` from Task 1.
- Produces:
  - `registerPdfFonts(doc: PDFKit.PDFDocument): { regular: string; bold: string }`. It registers `FontRegular` and `FontBold` when the files exist, otherwise it returns `Helvetica` and `Helvetica-Bold`. Fonts are resolved from `packages/api/fonts` (same candidate list as today; the path is relative to the new file's location).
  - `renderPayslips(views: PayslipView[], opts?: { compress?: boolean }): Promise<Buffer>`.

- [ ] **Step 1: Write the failing tests**

Count pages with `(buf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length` on `compress: false` output.
- **`'one payslip is one A4 page'`:** the buffer starts with `%PDF`, the page count is 1, and `/MediaBox [0 0 595.28 841.89]` is present.
- **`'month file has one page per view'`:** 3 views give 3 pages.
- **`'long names stay on one page'`:** a view with a 200-character employer name and employee name, plus the employer block, gives 1 page.
- **`'wfirma view with brak w pliku renders'`:** a view built by `buildPayslipView` from a wFirma record with all optional figures null renders 1 page without throwing.
- **`'empty list is rejected'`:** `renderPayslips([])` rejects with `Error('no_pages')`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/payslip/__tests__/render --silent`
Expected: FAIL, because the module does not exist yet.

- [ ] **Step 3: Implement `fonts.ts`, `render.ts` and switch the invoice generator to `registerPdfFonts`**

- Page setup: A4, 50pt margins.
- Use `doc.text(..., { width, ellipsis: true, lineBreak: false })` for header values, so that long names are cut instead of flowing onto a new page.
- Add a new page only between views (`doc.addPage()` before views 2..n).
- Month files get a page number `n / total` in the footer.

- [ ] **Step 4: Run payslip and KSeF PDF tests**

Run: `cd packages/api && npx jest src/services/hr/payslip src/services/ksef --silent`
Expected: PASS, with the KSeF suites unchanged.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/services/pdf packages/api/src/services/hr/payslip packages/api/src/services/ksef/invoice-pdf-generator.ts
git commit -m "feat(hr): payslip PDF renderer; shared PDF font lookup"
```

---

### Task 3: Employer NIP setting

**Files:**
- Modify: `packages/api/prisma/schema.prisma` (`Organization` gets `nip String?`)
- Create: `packages/api/prisma/migrations/20261217100000_organization_nip/migration.sql` containing `ALTER TABLE "organizations" ADD COLUMN "nip" TEXT;`
- Create: `packages/api/src/services/hr/payslip/payslip.service.ts` (the employer part; Task 4 adds the PDF part)
- Test: `packages/api/src/services/hr/payslip/__tests__/employer.test.ts`

**Interfaces:**
- Consumes: `HrAccess` and `HrAdminOnlyError` (`services/hr/hr-access.ts`), `isChecksAdmin` (`services/hr/checks/hr-checks.service.ts`), and `normalizeNip`/`isValidNip` from Task 1.
- Produces:
  - `class PayslipError extends Error { code: 'hr_invalid_nip' | 'hr_employer_personal' | 'hr_payslips_empty' | 'hr_payslip_not_found' }`. In `hrAccessError` (`routes/hr.routes.ts`), `hr_payslips_empty` and `hr_payslip_not_found` map to 404 and the other codes to 400, with body `{ error: code }`..
  - `interface EmployerInfo { name: string; nip: string | null; editable: boolean }`.
  - `class PayslipService` with constructor `(prisma: PrismaClient, clock: () => Date = () => new Date())` and these methods:
    - `getEmployer(access: HrAccess): Promise<EmployerInfo>`;
    - `setEmployerNip(access: HrAccess, nip: string | null): Promise<EmployerInfo>`;
    - `employerFor(owner: { organizationId: string | null; userId: string | null }): Promise<Employer>` (internal, used by Task 4).

- [ ] **Step 1: Write the failing tests** (mocked Prisma, following `checks/__tests__/hr-checks.service.test.ts`)

- **`'org admin sees organization name and nip, editable'`:** for an org admin, `organization.findUnique` returns `{ name: 'Firma Testowa', nip: '5260250274' }`, and the result is `{ name: 'Firma Testowa', nip: '5260250274', editable: true }`.
- **`'org member sees it read-only'`:** the same data with `editable: false`.
- **`'personal owner gets own name and KSeF NIP, not editable'`:**
  - setup: `organizationId: null`, the user is `{ firstName: 'Jan', lastName: 'Testowy' }`, and `kSeFConfig.findUnique` returns `{ ksefNip: '526-025-02-74' }`;
  - result: `{ name: 'Jan Testowy', nip: '5260250274', editable: false }`;
  - when the KSeF NIP is invalid, `nip` is null.
- **`'admin saves normalized nip'`:** `setEmployerNip(admin, '526 025 02 74')` calls `organization.update` with `{ nip: '5260250274' }`; `null` clears it.
- **`'invalid nip rejected'`:** `'5260250275'` rejects with `PayslipError` code `hr_invalid_nip`, and nothing is written.
- **`'member cannot set nip'`:** rejects with `HrAdminOnlyError`.
- **`'personal owner cannot set nip'`:** rejects with code `hr_employer_personal`.
- **`'employerFor uses the record owner, not the caller'`:**
  - `employerFor({ organizationId: 'o1', userId: 'u2' })` reads organization `o1`;
  - `employerFor({ organizationId: null, userId: 'u2' })` reads user `u2` and the KSeF config of `u2`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/payslip/__tests__/employer --silent`
Expected: FAIL.

- [ ] **Step 3: Add the schema field and migration, run `npx prisma generate`, and implement the employer part of `PayslipService`**

If a personal owner has no first or last name, use their e-mail as the employer name. The e-mail is printed only on that owner's own payslips.

- [ ] **Step 4: Run to verify they pass, and run tsc**

Run: `cd packages/api && npx prisma validate && npx jest src/services/hr/payslip --silent && npx tsc --noEmit -p .`
Expected: PASS, and tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add packages/api/prisma/schema.prisma packages/api/prisma/migrations/20261217100000_organization_nip packages/api/src/services/hr/payslip
git commit -m "feat(hr): employer NIP on the organization for payslips"
```

---

### Task 4: Payslip downloads in the service and REST

**Files:**
- Modify: `packages/api/src/services/hr/payslip/payslip.service.ts`, `packages/api/src/services/hr/hr.service.ts`, `packages/api/src/routes/hr.routes.ts`
- Test: `packages/api/src/services/hr/payslip/__tests__/payslip.service.test.ts`, `packages/api/src/routes/__tests__/hr.routes.payslip.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `PayslipService.single(access: HrAccess, recordId: string): Promise<{ buffer: Buffer; fileName: string }>`;
  - `PayslipService.month(access: HrAccess, period: string): Promise<{ buffer: Buffer; fileName: string }>`;
  - `HrService.payslips: PayslipService` with wrappers `downloadPayslip(userId, id)`, `downloadMonthPayslips(userId, period)`, `getEmployer(userId)` and `setEmployerNip(userId, nip)`;
  - routes:
    - `GET /api/hr/payroll/payslips.pdf?period=YYYY-MM`;
    - `GET /api/hr/payroll/:id/payslip.pdf`;
    - `GET /api/hr/employer`;
    - `PUT /api/hr/employer` with body `{ nip: string | null }`.

- [ ] **Step 1: Write the failing service tests** (mock Prisma; spy on `renderPayslips` and `buildPayslipView` with `jest.mock('../render')`)

- **`'single loads the record within historyWhere'`:** `payrollRecord.findFirst` is called with `where: { id, employee: access.historyWhere }` and `include: { employee: true, contract: true }`.
- **`'member gets a colleague record as not found'`:** `findFirst` returns null, and the call rejects with `PayslipError` code `hr_payslip_not_found`.
- **`'deleted employee record still downloads for admin'`:** the record's `employee.deletedAt` is set, and `single` resolves.
- **`'employer block only when caller can write'`:**
  - when `access.canWrite` returns true, `buildPayslipView` gets `includeEmployerCost: true`;
  - for a member's own row it gets false.
- **`'file name has period and short id only'`:** for record id `'0b9f2c1e-...'` and period `2026-11`, the file name is `pasek-2026-11-0b9f2c1e.pdf`.
- **`'month is admin only'`:** a member rejects with `HrAdminOnlyError`.
- **`'month sorts by last then first name and includes deleted'`:**
  - setup: records for (Zielińska Anna), (Adamski Piotr), (Adamski Jan), with Adamski Jan deleted;
  - views are rendered in the order Adamski Jan, Adamski Piotr, Zielińska Anna (`localeCompare` with `'pl'`);
  - the file name is `paski-2026-11.pdf`.
- **`'empty month'`:** rejects with code `hr_payslips_empty`.
- **`'employer comes from the record owner'`:** `employerFor` is called with the record's `employee.organizationId` and `employee.userId`.

- [ ] **Step 2: Write the failing route tests** (supertest with a mocked `hrService`, following `hr.routes.checks.test.ts`)

- **`'single payslip streams a PDF attachment'`:**
  - status 200;
  - `content-type` is `application/pdf`;
  - `content-disposition` is `attachment; filename="pasek-2026-11-0b9f2c1e.pdf"`.
- **`'invalid id is 400'`:** `/api/hr/payroll/not-a-uuid/payslip.pdf` returns 400.
- **`'not found is 404'`:** the service rejects with `PayslipError('hr_payslip_not_found')`, and the route returns 404 `{ error: 'hr_payslip_not_found' }`.
- **`'month needs a valid period'`:**
  - `?period=2026-13` returns 400;
  - `?period=2026-11` returns 200 with `paski-2026-11.pdf`;
  - `HrAdminOnlyError` returns 403 `{ error: 'hr_admin_only' }` (the body shape existing HR routes use);
  - `hr_payslips_empty` returns 404.
- **`'employer get and put'`:**
  - GET returns the service result;
  - PUT `{ nip: '5260250274' }` returns 200;
  - `hr_invalid_nip` returns 400;
  - `hr_employer_personal` returns 400;
  - a body `{ nip: 5 }` returns 400.
- **`'month route is not captured by the :id route'`:** GET `/api/hr/payroll/payslips.pdf?period=2026-11` calls `downloadMonthPayslips`, not `downloadPayslip`.

- [ ] **Step 3: Run to verify they fail**

Run: `cd packages/api && npx jest src/services/hr/payslip src/routes/__tests__/hr.routes.payslip --silent`
Expected: FAIL.

- [ ] **Step 4: Implement**

- Register `payslips.pdf` before `/:id/payslip.pdf`.
- Send with `res.setHeader('Content-Type','application/pdf')` and `Content-Disposition`, then `res.send(buffer)`.
- On error, log only `{ error: name, userId }`.

- [ ] **Step 5: Run to verify they pass; run the whole HR suite and tsc**

Run: `cd packages/api && npx jest src/services/hr src/routes/__tests__/hr.routes --silent && npx tsc --noEmit -p .`
Expected: PASS, and tsc prints nothing.

- [ ] **Step 6: Commit**

```bash
git add packages/api/src/services/hr packages/api/src/routes/hr.routes.ts packages/api/src/routes/__tests__/hr.routes.payslip.test.ts
git commit -m "feat(hr): payslip PDF downloads and employer NIP endpoints"
```

---

### Task 5: Web downloads and employer NIP line

**Files:**
- Modify: `packages/web/src/lib/api/endpoints.ts`, `packages/web/src/lib/api/hr.ts`, `packages/web/src/hooks/useHr.ts`, `packages/web/src/types/hr.types.ts`, `packages/web/src/components/hr/MyPayslips.tsx`, `packages/web/src/components/hr/PayrollTab.tsx`, `packages/web/src/i18n/locales/{en,pl,ru}.json`
- Create: `packages/web/src/components/hr/EmployerLine.tsx`, `packages/web/src/components/hr/download.ts`
- Test: `packages/web/src/components/hr/__tests__/EmployerLine.test.tsx`, plus additions to `MyPayslips.test.tsx` and `PayrollTab.test.tsx`

**Interfaces:**
- Consumes: the Task 4 routes.
- Produces:
  - endpoints `PAYSLIP: (id) => '/api/hr/payroll/<id>/payslip.pdf'`, `PAYSLIPS_MONTH: (period) => '/api/hr/payroll/payslips.pdf?period=<period>'` and `EMPLOYER: '/api/hr/employer'`;
  - `fetchPdf(path: string): Promise<Blob>` in `lib/api/hr.ts` (fetch with the Bearer token, the same pattern as `downloadKSeFInvoice`; throws `Error('download_failed')` when the response is not ok);
  - `saveBlob(blob: Blob, fileName: string): void` in `components/hr/download.ts` (object URL plus a temporary `<a download>`);
  - `fetchEmployer()` and `updateEmployerNip(nip: string | null)` (using `W`);
  - `useEmployer(enabled: boolean)` with query key `['hr','employer']`, and a mutation `updateEmployerNip` in `useHrMutations` that invalidates that key;
  - `type HrEmployer = { name: string; nip: string | null; editable: boolean }`.
- i18n keys under `hr.payslip`:
  - `download`, `month`, `failed`;
  - `employer` (`Employer: {name}`), `nip`, `change`, `save`, `cancel`;
  - `nipMissing`, `nipMissingPersonal`, `nipInvalid`.
- Polish copy:
  - `nipMissing`: `Uzupełnij NIP firmy — pojawi się na paskach`;
  - `month`: `Cały miesiąc (PDF)`.

- [ ] **Step 1: Write the failing tests**

- **`EmployerLine.test.tsx`:**
  - `'shows name and formatted nip'`: `{ name: 'Firma Testowa', nip: '5260250274', editable: true }` shows `Firma Testowa` and `526-025-02-74`.
  - `'admin edits nip'`: click `Change`, type `526-025-02-74`, click `Save`, and `updateEmployerNip.mutateAsync` is called with `'526-025-02-74'` (the server normalizes it).
  - `'invalid nip error is shown'`: the mutation rejects with code `hr_invalid_nip`, and the text `nipInvalid` (en copy) is visible.
  - `'missing nip hint for admin'`: `nip: null, editable: true` shows the en `nipMissing` copy.
  - `'personal owner sees KSeF hint, no edit'`: `editable: false, nip: null` shows `nipMissingPersonal` and no `Change` button.
- **`MyPayslips.test.tsx`:** `'each row has a PDF download'`. Clicking the row's `Download PDF` button calls `fetchPdf` with `/api/hr/payroll/<id>/payslip.pdf`, then `saveBlob` with `pasek-<period>-<id8>.pdf`.
- **`PayrollTab.test.tsx`:**
  - `'admin can download the whole month'`: for the admin role, `Whole month (PDF)` is enabled when rows exist, and clicking it calls `fetchPdf` with `/api/hr/payroll/payslips.pdf?period=<period>`;
  - `'no month button for a member'`: for the member role, the button is absent;
  - `'month button disabled when no rows'`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/web && npx jest src/components/hr --silent`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `EmployerLine` sits on the Payroll tab above the table and is rendered for the admin and personal roles.
- The download buttons show a spinner state while fetching. A failed download shows `hr.payslip.failed` inline.

- [ ] **Step 4: Run to verify they pass, plus web tsc and eslint on the changed files**

Run: `cd packages/web && npx jest src/components/hr --silent && npx tsc --noEmit 2>&1 | grep -v tests/e2e; npx eslint src/components/hr src/lib/api/hr.ts src/hooks/useHr.ts`
Expected:
- jest PASS;
- no tsc errors outside `tests/e2e` (the TS2554 in `tests/e2e/i18n/language-switch.spec.ts` is pre-existing);
- eslint prints nothing.

- [ ] **Step 5: Commit**

```bash
git checkout -- packages/web/tsconfig.tsbuildinfo
git add packages/web/src/lib/api packages/web/src/hooks/useHr.ts packages/web/src/types/hr.types.ts packages/web/src/components/hr packages/web/src/i18n/locales
git commit -m "feat(web): payslip PDF downloads and employer NIP line"
```

---

### Task 6: Docs and full verification

**Files:**
- Modify: `docs/wiki/hr.md` (a "Payslips (PDF)" bullet: what is printed, who downloads, the NIP source, no PESEL, wFirma statuses); `CHANGELOG.md` (Unreleased → Added); `CLAUDE.md` (add to the HR Key Patterns line: "Payslip PDF (`services/hr/payslip/`): pure view + pdfkit renderer; employer cost only for writers; NIP from `Organization.nip` (org) or KSeF (personal); null → `brak w pliku`/`—`, never 0")

- [ ] **Step 1: Update the docs**

- [ ] **Step 2: Full verification**

Run:
- `cd packages/api && npx jest --silent && npx tsc --noEmit -p . && npx eslint "src/**/*.ts" --quiet`
- `cd packages/web && npx jest --silent && npx eslint src --max-warnings 20`

Expected:
- every jest suite passes;
- tsc is clean;
- API eslint prints nothing;
- web eslint reports at most 20 warnings and 0 errors, none of them in changed files.

- [ ] **Step 3: Commit**

```bash
git add docs/wiki/hr.md CHANGELOG.md CLAUDE.md
git commit -m "docs: HR payslip PDF in wiki, changelog and CLAUDE.md"
```
