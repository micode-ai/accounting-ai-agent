# HR section with wFirma data: initiative and step 1 (wFirma import/export)

Follows part 1, `docs/superpowers/specs/2026-12-13-hr-org-access-design.md` (organization access: admin sees all, member sees own linked card).

## Intent

In the product owner's company, payroll is computed in wFirma ("Kadry i płace"). The HR section of our app must:

- let an **employee** see their own payslips (like the wFirma payslip) and a yearly total, and download a payslip as PDF, without access to wFirma;
- let the **AI** answer salary questions from exact figures, not estimates;
- warn the **admin** (the accountant is an organization admin) about anomalies;
- keep working **without wFirma** (own calculator, "calculate the month for everyone", paid status).

wFirma has no HR API: data moves through files the accountant exports from wFirma.

## Decisions taken with the product owner

| Topic | Decision |
|---|---|
| Who uses it | Admin = accountant (no new role); employees as organization members with a linked card |
| Admin's month | One monthly cycle: import / calculate the month, check, mark paid, hand over |
| Source of truth | wFirma always wins over our calculation for the same employee and month; imported rows are marked "from wFirma" and read-only |
| Anomalies | All six (below), shown in the HR section; urgent ones also via Telegram and Web Push; admins only |
| Employee view | Full payslip as in wFirma (without employer cost) + yearly total; PDF download |
| Import paths | HR section upload and chat / Telegram attachment |
| History | Several years back (year-over-year comparison, payslip archive) |
| Matching people | By PESEL (from the employee export). First import auto-creates cards; later imports hold new people for admin confirmation (anomaly 3) |
| Missing tax/ZUS columns | Import gross and net; tax and ZUS stored as unknown and shown as "not in the file" |
| Export to wFirma | Now: employees in wFirma's import format |
| Contracts | Row-by-row reconciliation (no stored contract salary needed) + import of wFirma "Umowy" |

## The initiative (each step its own spec section / plan / PR)

1. **wFirma import and export** (this document, detailed below).
2. **Web section `/hr`** (modelled on `/ksef`): admin month table "month × employees" with import and calculate buttons, "needs attention" list, employees and member linking; employee "my payslips" with payslip and yearly total.
3. **Anomalies**: row reconciliation (our calculator on the imported gross vs wFirma tax/ZUS/net, > 1 zł), missing month for a contract, unknown person, gross jump vs previous month without a contract change, not marked paid by the 10th, duplicate import with different amounts. Section list + Telegram/push for urgent ones (not paid by the 10th, duplicate with different amounts); admins only.
4. **Payslip PDF**.

Order chosen: data first (A). Alternatives considered: UI first (B: empty for a wFirma user until import exists) and a thin vertical slice (C: data model would be reworked when Umowy, history and anomalies arrive).

## Step 1: wFirma import and export

### Goals

- Import the three wFirma exports for one or more years: employees, contracts ("Umowy"), payroll positions ("Listy płac → Pozycje").
- Store imported payroll so existing HR reads, `get_payroll_records`, `get_salary_costs` and the AI use it immediately.
- Export our employees as a CSV wFirma's "Importuj z pliku" accepts.
- Import through REST, the web chat attachment and Telegram documents.

### Non-goals (later steps)

Web section screens, anomaly checks and notifications, PDF, the "calculate the month for everyone" button.

### Anti-goals

- Our calculation silently overriding a wFirma figure, or two different figures for the same person and month.
- Inventing tax or ZUS values that were not in the file.
- Any import by a non-admin, or into another organization.

### Observed file formats (product owner's wFirma, 13 Dec 2026)

All `.xlsx`, one worksheet named `Worksheet`, header in row 1, numbers as numbers, dates as dates. The last payroll row may be a totals row without an employee (skip rows without `Pracownik`).

- **Employees** (`pracownicy_DDMMYYYY.xlsx`, column scheme "Eksport danych pracowników", 32 columns): `Imię, Nazwisko, Drugie imię, PESEL, Nazwisko rodowe, Imię matki, Imię ojca, Obywatelstwo, Data urodzenia, Miejsce urodzenia, Numer dowodu, Adres e-mail, Numer telefonu, Numer rachunku bankowego, Identyfikator dla ZUS, Identyfikator podatkowy, Oddział NFZ, Urząd skarbowy, Inny rodzaj dokumentu identyfikacyjnego, Numer identyfikacyjny, Dokument wydany w państwie, Stopień niepełnosprawności, Uprawnienia do emerytury i renty, Ulica, Nr domu, Nr lokalu, Kod pocztowy, Miasto, Gmina, Poczta, Powiat, Województwo`.
- **Payroll positions** (`Tabela_DDMMYYYY.xlsx`, default scheme, 12 columns): `Pracownik, Data wypłaty, Lista płac, Umowa, Zapłacono, Pozostało, Wypłata, Brutto, Koszt, Wyn. zasadnicze, Premia, Nadgodziny`. Optional extra columns the accountant can add in wFirma: `Podatek, ZUS Pracownika, ZUS Płatnika, PPK płatnika, PPK pracownika, Składniki, Dział`. `Lista płac` looks like `1/12/2026` (number/month/year); `Umowa` like `OZ 21/2026`; `Pracownik` is "Surname Firstname".
- **Contracts** ("Umowy" export, also named `Tabela_DDMMYYYY.xlsx`, 10 columns, confirmed on the real export): `Lp., Numer umowy, Pracownik, Rodzaj, Umowa od, Umowa do, Czas trwania, Netto, Brutto, Koszt`. Dates as dates, amounts as numbers, `Czas trwania` text like `1M`, `29D`, `1L 6M 20D`; no totals row. `Rodzaj` labels are the wFirma filter values: `umowa o pracę`, `umowa zlecenie`, `umowa o dzieło`, `kontrakt menedżerski`, `umowa organu zarządzającego`, `dywidenda` (only the board label occurs in the sample). In this company a new board contract is made **every month** with a round agreed **net**, plus one long contract 2024–2026. Payroll and contracts exports share the file name prefix, so kind detection is by headers only.

The detector must not depend on column order (wFirma lets users reorder), only on header names (case- and diacritic-insensitive match, trimmed).

### Design

**Kind detection.** `detectHrFile(buffer, fileName)` reads row 1 and returns `employees` (has `PESEL` and `Imię` and `Nazwisko`), `payroll` (has `Pracownik`, `Lista płac`, `Brutto`, `Wypłata`), `contracts` (has `Numer umowy` and `Rodzaj`), or `unknown`. A shared upload dispatcher tries HR detection and the existing RZiS/statement detection, so one attachment entry point serves both.

**Data model** (Prisma; one migration):
- `Employee`: keep `pesel`; add `externalSource` (`wfirma` | null).
- `EmploymentContract`: add `externalNumber String?` (e.g. `OZ 21/2026`, unique per organization/personal scope together with the employee), `source` (`manual` | `wfirma`), `agreedNet Decimal?`. Imported contracts: type mapped from `Rodzaj` (umowa o pracę → employment, umowa zlecenie → mandate_contract, umowa o dzieło → work_contract, umowa organu zarządzającego → board_resolution, dywidenda → dividend; kontrakt menedżerski and anything else → row skipped and listed in the import report), `startDate`/`endDate` from `Umowa od/do`, `baseSalaryGross` from `Brutto`, `agreedNet` from `Netto`, status `active` if today is within the dates else `terminated`; `pit2Filed` default **false** for imported contracts (the owner said "no" by default; the admin corrects it once).
- `PayrollRecord`: add `source` (`calculated` | `wfirma`), `externalList String?` (the `Lista płac` value), `paidAmount`/`remainingAmount` (`Zapłacono`/`Pozostało`), `zusEmployeeTotal`/`zusEmployerTotal Decimal?` (wFirma gives totals, not components), and make the tax/ZUS component fields nullable: for imported rows the components stay null; `incomeTax`, `zusEmployeeTotal`, `zusEmployerTotal` are null when the file lacks those columns ("not in the file"). `netAmount` = `Wypłata`, `grossAmount` = `Brutto`, `totalEmployerCost` = `Koszt`, `bonuses` = `Premia`. Existing readers must treat null as unknown (never as 0) — see Consumers.
- `period` = month/year from `Lista płac` (`n/MM/YYYY` → `YYYY-MM`); fallback the month of `Data wypłaty`.
- `paidAt`: `Data wypłaty` when `Pozostało` is 0 and `Zapłacono` > 0; otherwise null.
- New `HrImport`: id, scope (`organizationId` or personal `userId`, via HR access `createData`), `createdBy`, `kind`, `fileName`, `status` (`applied` | `needs_confirmation`), `summary Json` (counts: created, updated, unchanged, skipped with reasons), `pendingRows Json?` (rows held for confirmation), timestamps.

**Matching.**
- Employees file: match by PESEL within the caller's HR scope; update the card's fields from the file (file wins for fields it has, empty cells do not erase); no PESEL → match by first+last name, else create.
- Contracts and payroll rows: person by `Pracownik` ("Surname Firstname", also try reversed) against cards in scope, case/diacritic-insensitive; contract by `externalNumber` for that employee.
- **First import** (no `wfirma`-sourced employees in scope yet): unknown people are created automatically. **Later imports**: rows of unknown people are not applied; the import gets status `needs_confirmation` with those rows in `pendingRows`; `POST /api/hr/imports/:id/confirm` with `{ create: [names], skip: [names] }` applies them. Payroll rows whose contract number is unknown create a contract from the row (type unknown → `board_resolution` only if the number starts with `OZ`, else type left for the admin and the row's reconciliation is skipped in step 3).

**Upserts and source of truth.** A wFirma payroll row replaces any `calculated` record of the same employee and period (the calculated one is deleted and counted in the summary as "replaced our calculation"); an existing `wfirma` record of the same employee, period and list is updated if amounts differ (counted as "changed") and left alone if equal ("unchanged"). Imported records are read-only: `savePayrollRecord`, delete and contract updates refuse `source = wfirma` records with a clear error, except `markPayrollPaid` and the PIT-2 flag on contracts.

**Access.** Import, confirm and export are admin-only (HR access `canCreate`; members get `hr_admin_only`). Everything is created with `access.createData`, so it lands in the organization (or personal scope without one).

**Entry points.**
- REST: `POST /api/hr/import` (multipart `file`, `.xlsx` or `.csv`, ≤ 5 MB) → `{ importId, kind, status, summary, pending? }`; `GET /api/hr/imports` (recent imports); `POST /api/hr/imports/:id/confirm`; `GET /api/hr/employees/export/wfirma` → CSV.
- Web chat: the existing attachment button sends `.xlsx`/`.csv` to a dispatcher that routes RZiS to the statement upload and HR files to the HR import, then posts an automatic chat message with the summary (like the statement flow), so the AI continues the conversation.
- Telegram: new handler for documents (`.xlsx`, `.csv`, `.xml`) in private chats of linked users → same dispatcher → reply with the localized summary; held people listed with a link to the web section (confirmation itself happens on the web or in chat via a tool).
- AI tools: `list_hr_imports` (recent imports and what is pending) and `confirm_hr_import` (admin; create/skip held people).

**Export to wFirma.** CSV, UTF-8 with BOM, comma separator, header names exactly as the employees export above (only columns we hold are filled: Imię, Nazwisko, PESEL, Data urodzenia, Adres e-mail, Numer telefonu, Numer rachunku bankowego, Urząd skarbowy, Ulica, Kod pocztowy, Miasto; others empty). Admin only.

**Consumers that must handle imported rows.**
- `get_payroll_records` / formatter: show "not in the file" for null tax/ZUS; show source.
- `get_salary_costs` HR level and `get_hr_summary`: sums use gross and employer cost (always present).
- The HR calculator path is unchanged for `calculated` records; YTD sums for our calculation (`getYtd`) also count `wfirma` rows (gross for the ZUS cap; tax base unknown for imported rows → our 32% bracket estimate falls back to gross minus employee ZUS total when known, else gross; documented as an estimate).

**Privacy.** Files contain PESEL and bank accounts: they are parsed in memory and never stored or logged; only the parsed fields we keep are saved. `pendingRows` holds only name, matched kind and the row's amounts (no PESEL). Logs carry counts, never names or PESEL.

### Builder-check calls (decided by the designer)

- **Several payroll lists per person and month** (bonus or correction lists) are separate records: the unique key becomes employee + contract + period + `externalList` (null for our calculated records, which keep one per employee/contract/period). Per-period readers sum all rows of a person-month.
- **Paid status on re-import:** amounts always follow the file; the paid mark is only ever *set* by an import (file says `Pozostało` = 0 and `Zapłacono` > 0), never cleared. A mark the admin set in our app survives a later export that still shows an open balance. Paid fields do not count in "changed / unchanged".
- **Existing manual contracts:** when an imported contract number is new for an employee who has exactly one active `manual` contract of the same type without `externalNumber`, the import attaches the number (and `source = wfirma`) to that contract instead of creating a second one; otherwise it creates a new contract. The summary reports "linked to an existing contract".
- **Ambiguous names are never guessed:** a payroll or contract row matches a card only when exactly one card in scope matches the normalized name (either word order). Zero matches follow the first-import / confirmation rule; two or more matches are always held as `needs_confirmation`, where the admin picks the card (confirm payload: `{ assign: [{ row, employeeId }], create: [...], skip: [...] }`). A card created from payroll without PESEL gets its PESEL from a later employees import when exactly one card matches the name and has no PESEL; otherwise the employee row is held too.
- **Contract number equality:** payroll `Umowa` and contracts `Numer umowy` show the same string (`OZ 21/2026`) in wFirma; match after trimming and collapsing spaces.

### Left to the builder

File layout (suggested `services/hr/wfirma-import/`), parser library (`exceljs` is already a dependency), CSV parsing for `.csv` uploads, exact summary wording (pl/en/ru), how the dispatcher is wired in the web chat, Redis vs DB for nothing (state lives in `HrImport`).

### Docs

`docs/wiki/hr.md` (import/export, source of truth, null semantics), `docs/WFIRMA_INTEGRATION.md` (HR files section with the observed headers), help topic "Importing payroll from wFirma" (pl/en/ru, including how to add the `Podatek`/`ZUS` columns in wFirma's "Pozycje" view and how to export each file), CHANGELOG, CLAUDE.md HR line.
