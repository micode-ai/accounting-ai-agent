# HR payslip PDF (pasek wynagrodzeń) — design

Step 4 of the HR initiative (1 wFirma import, 2 web `/hr`, 3 payroll checks — all shipped).

## Intent

The owner wants a payslip PDF for three uses, in their words: **distribution, archive and audit** ("для раздачи, архива и проверки").

- **Distribution:** each employee gets their own payslip for a month. It is readable by a non-accountant and never shows employer-side figures.
- **Archive:** the admin saves a whole month in one action, not N single downloads.
- **Audit:** a reader can tell where every figure came from: our calculation or a wFirma payroll list (with its number), when the file was generated, and which figures the source did not contain.

The owner distributes payslips themselves for now. Employees who have an account download their own; the admin forwards the file to the rest. Sending payslips by e-mail or Telegram is **out of scope** and may become a later step.

## Goals

1. **Single payslip.** One payroll record becomes a one-page A4 PDF, in Polish.
   - The admin can download it for any visible record.
   - A member can download it only for their own records (rows of the employee card linked to them).
2. **Whole month.** One multi-page PDF with one page per payroll record of the month, sorted by last name then first name. Only the admin, or the owner of personal records, can download it.
3. **Admin pages show employer cost.** On pages generated for the admin (single and month), a "Koszt pracodawcy" block is added at the bottom. A member's payslip never contains it.
4. **Download buttons on the web:**
   - in My payslips, one per row;
   - in the Payroll tab, one per row plus a "Cały miesiąc (PDF)" button for the selected period.

## Non-goals

- Sending payslips (e-mail, Telegram, push).
- A chat tool. The generator should be reusable later, but no tool in this step.
- Editing or recomputing amounts. The PDF prints what is stored.
- Electronic signatures and PDF/A.
- Layouts in other languages. The payslip is a Polish HR document; the UI around it stays localized.

## Anti-goals (a failure even if it "works")

- **Invented figures.** A figure that is null in the record must print "brak w pliku" for wFirma rows and "—" for calculated rows, never 0,00. For wFirma rows, a component that the file does not split out (emerytalne/rentowe/chorobowe/zdrowotne) is not derived from totals.
- **Leaked figures.** A member gets someone else's payslip, or an employer-side figure on their own. Access must go through `resolveHrAccess` and `redactEmployerCost`; not visible = 404, as everywhere in HR.
- **PII where it does not belong:**
  - PESEL, bank account or address on the payslip;
  - names or amounts in logs;
  - names in the file name. The file name uses the period and a short id only, e.g. `pasek-2026-11-<8 chars of record id>.pdf` and `paski-2026-11.pdf`.
- **Polish letters rendered as boxes.** Reuse the bundled Roboto/DejaVu fonts that the KSeF invoice PDF uses.

## Approaches considered (owner picked 1)

1. **Server-side with `pdfkit` (picked).** `pdfkit` and Polish fonts are already used by `services/ksef/invoice-pdf-generator.ts`. Access checks and redaction already run on the server, so a member cannot obtain a foreign payslip or employer figures. A later chat tool or sending step can reuse the same generator.
2. **In the browser (jspdf / react-pdf).** Needs a new dependency and fonts in the web bundle. The month archive would be assembled client-side, and chat or sending could not reuse it. Rejected.
3. **Print page plus the browser's "Save as PDF".** No real file, the look depends on the browser, and a month becomes one long page. Unreliable for archive and audit. Rejected.

## Payslip content (one page)

Header:

- **Employer:** the organization name (`Organization.name`), or for personal records the owner's first and last name.
- **Employer NIP (owner's decision after the builder check):**
  - Organization records: a new nullable `Organization.nip` that an org admin fills in. Every payslip of the organization prints the same NIP, whoever downloads it.
  - Personal records: the owner's `KSeFConfig.ksefNip`.
  - Empty → the NIP line is omitted, never guessed from an admin's KSeF config. No wFirma API call.
- **Title:** "Pasek wynagrodzeń" for employment, "Rozliczenie umowy" for mandate/work contracts, "Wynagrodzenie z tytułu uchwały" for board resolution, "Dywidenda" for dividends.
- **Employee** (first and last name), **period** (`MM/YYYY`) and **contract type** (Polish label).
- **Source:** "Naliczenie w systemie" for calculated rows; "Lista płac wFirma <externalList>" for wFirma rows.
- **"Wygenerowano: <date>".**

Body (amounts in Polish format `5 000,00 zł`):

| Line | Calculated row | wFirma row |
|---|---|---|
| Wynagrodzenie brutto | `grossAmount` | `grossAmount` |
| w tym premie | `bonuses` when > 0 (already inside brutto) | `bonuses` when > 0 (wFirma brutto includes premia) |
| w tym obniżenie wynagrodzenia | `deductions` when > 0 (our calculator subtracts it from brutto) | not printed (no such column in the file) |
| Składki ZUS pracownika | sum of emerytalne + rentowe + chorobowe | `zusEmployeeTotal` or "brak w pliku" |
| emerytalne / rentowe / chorobowe | each component | not printed (the file does not split them) |
| Składka zdrowotna | `zusZdrowotne` | not printed separately (included in the wFirma total, see below) |
| Podstawa opodatkowania | `taxBase` | `taxBase`, or "brak w pliku" |
| Zaliczka na PIT | `incomeTax` | `incomeTax`, or "brak w pliku" |
| **Do wypłaty** | `netAmount` | `netAmount` |
| Wypłata | "Wypłacono: <paidAt>" or "nie wypłacono" | status only, no date (see below) |

- **wFirma ZUS total.** Whether it already includes health insurance differs by file. The payroll checks match both readings for that reason. The payslip prints the total under the neutral label "Składki ZUS pracownika (wg listy płac)" and does not split it.
- **Brutto lines (builder check, my call):** `grossAmount` already contains bonuses and has deductions subtracted, so they print as indented "w tym …" lines under brutto. They are never separate add/subtract lines, which a reader would count twice.
- **wFirma payout status (builder check, my call):** the import sets `paidAt` only on a fully paid row, and falls back to the import day when the file has no payment date, so the stored date cannot be trusted as a payment date. wFirma rows therefore print the status from the list without a date:
  - "Wypłacono (wg listy płac)" when `paidAt` is set or `remainingAmount` = 0 with `paidAmount` > 0;
  - "Wypłacono częściowo: X zł, pozostało: Y zł" when `paidAmount` > 0 and `remainingAmount` > 0;
  - "Nie wypłacono" otherwise.
  Calculated rows print the `paidAt` date the admin set.
- **Employer block** (admin pages only): "Koszt pracodawcy" with the employer ZUS total (components for calculated rows; `zusEmployerTotal` for wFirma rows) and `totalEmployerCost`. Null prints as above.
- **Footer:** "Dokument wygenerowany w eKsięgowy AI na podstawie danych <source>." plus the page number on month files.

## Access and endpoints

All endpoints sit under the existing HR router and auth middleware.

- **`GET /api/hr/payroll/:id/payslip.pdf`**
  - Uses the record visibility of `getPayrollRecords` (history scope, so payroll of deleted employees stays downloadable).
  - Not visible → 404.
  - The employer block is included only when `access.canWrite(record.employee)`, the same rule as `redactEmployerCost`.
- **`GET /api/hr/payroll/payslips.pdf?period=YYYY-MM`**
  - Admin or personal-records owner only. A member gets 403 `hr_admin_only`.
  - Empty month → 404 `hr_payslips_empty`.
  - One page per visible record of that period, including records of deleted employees.
- **Response:** `Content-Type: application/pdf` and `Content-Disposition: attachment; filename=...` (names as above). Invalid id or period → 400.

## Employer NIP setting

- **Schema:** `Organization.nip String?` with a migration. Stored as 10 digits, without dashes.
- **`GET /api/hr/employer`:** returns `{ name, nip, editable }`. For personal records it returns the owner's name and `KSeFConfig.ksefNip`, with `editable: false`.
- **`PUT /api/hr/employer`** `{ nip: string | null }`:
  - org admin only; a member gets 403 `hr_admin_only`; personal records get 400 `hr_employer_personal`;
  - the NIP must be 10 digits with a valid checksum (weights 6,5,7,2,3,4,5,6,7). Dashes and spaces are stripped before the check. Invalid → 400 `hr_invalid_nip`.
- **Web:** on the Payroll tab, visible to the admin and the personal owner, a line "Pracodawca: <name>, NIP <nip>":
  - admin: a "Zmień" button opens a small inline input;
  - empty NIP: an amber hint "Uzupełnij NIP firmy — pojawi się na paskach";
  - personal owner: no input, and when the NIP is empty a hint to configure KSeF.

## Web

- `lib/api/hr.ts` downloads as a blob with `responseType: 'blob'` (like the KSeF download) and saves it through an object URL.
- **My payslips:** a PDF icon button per row.
- **Payroll tab:** a PDF icon button per row, plus "Cały miesiąc (PDF)" next to the month picker, shown to the admin and the personal owner only. Disabled when the month has no rows.
- Button labels are localized (en/pl/ru); the PDF itself is Polish.

## Constraints

- Follow existing patterns: `pdfkit`, the font lookup from `invoice-pdf-generator.ts` (extract a shared helper if that is cleaner), `resolveHrAccess`, Zod validation and route tests with supertest.
- The generator is a pure function from view data to a PDF buffer (`renderPayslips(pages, { generatedAt })`). Data loading and access checks live in the service, so the layout can be tested without a DB.
- No new npm dependencies.
- Logs carry userId, record count and error names only.

## Left to the builder

- Exact layout, spacing and typography within one A4 page.
- Whether to stream the PDF or buffer it (a month is at most a few dozen pages).
- How to test the PDF content: for example, by extracting the text from the generated buffer, or by testing the view model plus a smoke test that the buffer starts with `%PDF`.
- The exact name of the shared font helper and where it lives.
