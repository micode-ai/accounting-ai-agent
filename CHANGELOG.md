# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **"How much did I earn this year" orchestrator** — `estimate_year_result` answers from the best available source (interim RZiS → wFirma KPiR → wFirma documents → KSeF invoices + AI Budget company expenses → ask the user) and labels source and confidence. (AIA-143)
- **Salary and board remuneration answers** — `get_salary_costs` reads interim RZiS line B.III, HR module payroll or the KPiR salaries column; board remuneration under uchwała is reported separately from HR records of that type. (AIA-145)
- **Payroll tax figures for 2027** — annual ZUS cap 300,990 zł; payroll picks the tax configuration of the payroll period's year. (AIA-146)
- Help topics "How much did I earn and how much did I pay in salaries" and "Payroll rates for 2027" (pl/en/ru). (AIA-146)
- **HR payroll**: PIT-2 per contract, mark payroll paid (`PATCH /api/hr/payroll/:id/paid`, `mark_payroll_paid`), tools `update_hr_contract`, `update_absence`, `get_vacation_balance` (with 20/26-day entitlement); help topic "How tax is calculated in payrolls". (AIA-147)
- **HR data shared within an organization** — the organization admin sees and manages all employees, contracts and payrolls; a member sees only the employee card linked to them, read-only. Linking by email (`update_employee` `linkedUserEmail`, `PUT /api/hr/employees/:id` `linkedUserId`, `GET /api/hr/employees/:id/link-suggestion`); help topic "Who sees HR data in an organization". Deleting an admin's account no longer deletes organization HR data.
- **wFirma HR import and export** — import wFirma's employee, contract (Umowy) and payroll (Listy płac → Pozycje) exports from the web chat, Telegram or `POST /api/hr/import`; people matched by PESEL, unknown or ambiguous people held for the admin (`list_hr_imports`, `confirm_hr_import`, `POST /api/hr/imports/:id/confirm`); wFirma payroll replaces our calculation and is read-only; missing tax/ZUS columns shown as "not in the file". Employee export in wFirma's import format (`GET /api/hr/employees/export/wfirma`). Help topic "Importing employees and payroll from wFirma".
- **Web HR section `/hr`** — tabs Payroll (month view, "Calculate month" with preview and all-or-nothing save), Employees (former employees, member link, CSV for wFirma), Contracts, Absences (vacation balance from the stored 20/26-day entitlement), Import (held rows); a member sees only "My payslips" with the yearly total and vacation days left, never the employer's cost (also hidden from members in chat answers).
- **HR payroll checks** — a Checks tab in `/hr` (badge with the open count, a banner on the Payroll month) lists wFirma figures that differ from our calculation by more than 1 zł, missing months, imports waiting for confirmation, gross jumps above 20%, salaries unpaid after the 10th and amounts changed by a re-import; "Checked, all fine" and "Don't reconcile this employee". Urgent items go once a day to admins via Telegram and push (name and month only). `GET /api/hr/checks`, `POST|DELETE /api/hr/checks/:key/dismiss`, `POST|DELETE /api/hr/checks/mute/:employeeId`, tool `list_hr_checks`, help topic "HR payroll checks".
- **HR payslip PDF** — a Polish one-page payslip per payroll row (download in Payroll and My payslips) and the whole month in one PDF for the admin; source, list number and generation date printed, figures missing from a wFirma file shown as "brak w pliku", employer cost only on the admin's copy, no PESEL or bank account. The employer NIP is set by the organization admin on the Payroll tab (personal records use the KSeF NIP). `GET /api/hr/payroll/:id/payslip.pdf`, `GET /api/hr/payroll/payslips.pdf`, `GET|PUT /api/hr/employer`.
- **Payslip from the chat** — "send me my payslip" in the web chat or Telegram returns the PDF: own payslip, or for an admin an employee by name or every payslip of a month (`get_payslip`). The web shows download buttons under the answer (kept in history, access checked on every download); the Telegram bot sends the file only in a private chat and refuses in groups without naming anyone. Ambiguous names are asked back, former employees can be found; no amounts in chat texts or logs.

### Changed
- The chat, receipt reading and text-to-speech use GPT-6 and `gpt-audio-1.5`, because OpenAI switches off its TTS models on 2027-01-06 and GPT-4o on 2027-01-14. Stored GPT-4o and GPT-4.1 settings are replaced at call time. (AIA-172)

### Fixed
- The assistant no longer invents the tax micro-account number: `get_tax_micro_account` computes the mikrorachunek podatkowy from the NIP or PESEL, and the prompt forbids account numbers from memory. (AIA-174)
- AI costs are read from the LangSmith v2 API (v1 run queries stop on 2027-02-15). When LangSmith cannot be read, the admin panel shows "—" and the cost pages say the data is unavailable, instead of zero costs. (AIA-171)
- HR: the payslip of an admin's or member's own personal (non-organization) employee downloads; before, the organization scope hid it (404).
- HR wFirma import: an empty tax/ZUS cell is "not in the file" (null), never 0; US-style numbers (1,234.56) read correctly; a board contract created from a payroll row is open-ended (no longer "terminated" after its first month); rows of one person and month without a list number are held back and counted (never merged, never "first wins"); numbers grouped by thousands (1.234 / 1,234,567) read as thousands; a tax/ZUS cell empty in any row flags missing tax/ZUS. Organization imports and check marks go with the organization (hard delete of its last member, last admin leaving), and an orphaned organization holding imports is not claimable by name. "No KPiR" is remembered only for an ERROR answer, per wFirma company; HTTP errors stay outages.
- HR: one card per organization member is enforced by a unique index (concurrent links); organization HR data is deleted with its organization instead of becoming the uploader's personal data; a user hard-delete runs in one transaction; linking without an organization says so in chat; birth and leave dates can be cleared.
- HR web: employee pickers and lists load every employee (no silent stop at 100).
- Year result / salary costs: a full-accounting company (no KPiR) no longer gets "KPiR unavailable" and a counted wFirma call on every answer; a member's own payslips no longer pass for company salaries; the AI Budget note no longer claims "not connected" when the lookup failed or no account is labelled company; vacation balance uses the Warsaw year.
- PDFs generated on the server (KSeF invoices, payslips) now render Polish letters in production: the API image installs DejaVu fonts.
- `get_financial_summary` no longer reports gross revenue, zero expenses and "taxes unpaid": it sums net sales of revenue documents and booked expenses, paginated, in PLN. (AIA-141)
- The assistant no longer claims "no salaries paid" from the empty HR module, or "no payments" without checking any source. (AIA-145)
- Mobile layout of the KSeF invoices header and filters, and the chat input padding. (AIA-140)
- **Payroll tax advances** follow the statute: employment 32% only above 120,000 zł of year-to-date tax base (was: above 10,000 zł a month); board remuneration, zlecenie and dzieło at a flat 12%; the 300 zł reduction only with PIT-2; zlecenie KUP after social ZUS; dividend tax rounded to full zloty; year-to-date sums per relevant contract types; the annual ZUS cap also applies to umowa zlecenie. (AIA-147)
- **Security:** updating an HR contract or absence can no longer reassign it to another employee (`employeeId` was passed through to the update, so a record could be attached to an employee of another account). (AIA-147)

## [1.1.0] - 2026-06-03

Second release. Adds proactive tax-deadline reminders, chat productivity
features, and per-user usage analytics on top of 1.0.0, alongside a large
internal refactor pass to break up oversized services and components.

### Added
- **Proactive tax-deadline reminders (Telegram)** — an hourly scheduler DMs linked Telegram users about upcoming Polish statutory deadlines, deduplicated once per day via Redis. (AIA-106)
- **Contextual tax-deadline nudges in chat** — the chat sidebar now surfaces upcoming deadlines from the tax calendar so they are visible without leaving the conversation. (AIA-107)
- **Clickable starter prompts** — suggestion chips on the empty-chat screen are now clickable buttons that submit the query in one tap (previously inert text); two new starters added: "List my unpaid invoices" and "Show upcoming tax deadlines". (AIA-114)
- **Saved prompt shortcuts** — users can save frequently used AI commands for one-tap reuse (20 shortcuts on the free plan, unlimited on pro). (AIA-115)
- **Personal AI usage analytics** — a per-user analytics dashboard showing activity over time, top tools used, and usage-quota consumption. (AIA-116)

### Changed
- **TelegramBotService** decomposed from a 723-line monolith into focused sub-modules (AI routing, OCR receipt flow, Redis-backed rate limiting). (AIA-108)
- **AuthController** split from a 652-line monolith into AuthCore / OAuth / Token / Profile controllers. (AIA-109)
- **i18n types** are now derived from the JSON locale data instead of ~950 lines of hand-maintained interfaces. (AIA-110)
- **KSeFDirectSendForm** refactored to separate calculation, form state, and submission concerns. (AIA-112)
- **EmailService** HTML templates extracted from inline JS template literals into standalone per-locale `.html` files under `packages/api/templates/email/`; the service shrank from 649 to 277 lines. (AIA-113)
- **HRService** god class split into per-domain HR services. (AIA-117)

### Fixed
- `checkResourceLimitFromData` now uses `const` for the non-reassigned limit value. (AIA-104 follow-up)
- Web ESLint warning count brought back under the `--max-warnings 20` CI gate that was failing the Lint job.

### Known issues
- AI tool factories still use `(tool as any)(...)` casts. The typed `DynamicStructuredTool` alternative (AIA-111) was reverted because it makes the TypeScript compiler exhaust memory during the API typecheck; the cast is intentionally retained until a non-OOM fix exists.

## [1.0.0] - 2026-06-01

First tagged release. Summary of the capabilities shipped to date.

### Added
- **AI accounting assistant** — chat agent (LangGraph) with 50+ domain tools, localized markdown responses (pl/en/ru), and persistent cross-session context memory.
- **wFirma integration** — invoices, contractors, and accounting operations via the wFirma API with retry logic and a PostgreSQL TTL cache.
- **KSeF e-invoicing** — FA(3) XML generation and submission through both the wFirma and Direct API adapters, status polling, and UPO download.
- **OCR receipts via Telegram** — photograph a receipt in the Telegram bot and book it as a wFirma expense in one tap, using the per-user OpenAI key.
- **Contractor autofill** — GUS BIR1.1 and Biała Lista (MF) lookup from a NIP, with placeholder handling when an entry is not yet registered.
- **Organizations & sharing** — company-grouped users with admin/member roles, membership approval, and shared AI conversations with real-time polling.
- **Referral program** — unique referral codes, Stripe credit for referrers, and discount coupons for referred users.
- **Tax calendar** — Polish statutory deadlines (VAT, CIT, PIT, ZUS, PCC, dividends) with weekend/holiday shifting.
- **HR / payroll** module.
- **Text-to-speech & voice input** — OpenAI TTS (higher-quality voices with a user key) and Web Speech dictation.
- **Authentication** — JWT with Google OAuth.

[Unreleased]: https://github.com/micode-ai/accounting-ai-agent/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/micode-ai/accounting-ai-agent/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/micode-ai/accounting-ai-agent/releases/tag/v1.0.0
