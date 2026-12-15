# Chat payslip ("send me my payslip") — design

Date: 2026-12-14. Follows AIA-152 (payslip PDF).

## Intent

A user writes in the AI chat (web or Telegram) "send me my payslip" and gets the PDF file, not a text
with figures. An org admin (or the JDG owner) can also ask for any employee's payslip or for the whole
month ("send Alona's payslip for November", "all payslips for November").

## Goals

- Own payslip: a member gets the payslip of the card linked to them; an admin gets their own linked card.
- Admin: one employee's payslip, or the month bundle (every payslip of a month in one PDF).
- Web: a "Download PDF" button under the assistant answer, kept in the history (works again later).
- Telegram: the bot sends the PDF as a document in a private chat.

## Non-goals

- No new PDF layout; reuse `services/hr/payslip/` (`downloadPayslip`, `downloadMonthPayslips`).
- No e-mail delivery, no scheduled sending.
- No new access rules: `resolveHrAccess` stays the only gate.

## Anti-goals (a failure even if it works)

- Amounts, PESEL or bank accounts in the assistant text, tool text, message metadata or logs.
- A file in a Telegram group chat (everyone in it would see the salary).
- A guessed employee: an ambiguous name is asked back, never picked.
- A shareable link that bypasses login.

## Approaches

1. **Attachment reference in message metadata (chosen).** The tool resolves the record(s) and records a
   reference in a per-run collector (same pattern as the AI Budget binding's `nonCompanyDataUsed`). The
   assistant message gets `metadata.payslips = [{ kind: 'record', recordId, period } | { kind: 'month', period }]`.
   Web renders download buttons that call the existing authenticated routes; Telegram (private chat)
   renders and sends the files. Access is re-checked on every download; the button survives in history.
2. One-time 5-minute link in the text: no new web UI, but the link lives in history, can be forwarded,
   and is dead after 5 minutes. Rejected.
3. The tool sends the file itself: the tool does not know the channel; threading it through the agent is
   invasive and does nothing for web. Rejected.

The user picked 1 ("Б" scope: own + admin for anyone / whole month).

## Behaviour

Tool `get_payslip` (HR tools, per-run so it can write into the collector), inputs:
`employee?` (name text, admin only), `period?` (YYYY-MM), `wholeMonth?` (boolean, admin only).

- No `employee`: the caller's linked card. No linked card → text saying so (and, for an admin, that they
  can name an employee).
- `employee` (my call): matched among the cards the caller **can write** (`canWrite` per card in
  `resolveHrAccess`): an org admin → the org's cards and their own personal ones; a member → only their own
  personal staff. Any other name → not found (no hint that the person exists).
- Former (soft-deleted) employees are found too (my call): matching and the record lookup use the history
  scope, the same scope the PDF route already serves ("payroll of former employees stays downloadable").
  A former card is labelled "(former)" in the candidate list.
- 0 matches → not found; >1 → the tool lists the candidate names and asks which one (no attachment).
- No `period`: the latest period that has a payroll record for that card; a given period with no record for
  that card → "no payslip for that month" (and the latest period that has one).
- Several records of the card in that period (two contracts): one attachment per record.
- `wholeMonth`: admin / JDG owner only, same rule and same scope as `/payroll/payslips.pdf` (an org admin's
  month bundle stays org-only, as today); no `period` → the latest month with any record in that scope; a
  month with no records → "no payslips for that month".
- Repeated tool calls in one run: attachments are de-duplicated.
- **Telegram group / non-private chat (my call, from the anti-goals):** the tool does not run its lookup at
  all. It returns only "I send payslips only in a private chat with the bot" — no name, no period, no
  attachment, so nothing about the request reaches the group or the stored conversation. The channel signal
  is the existing `aiBudgetCompanyOnly` flag (set from `ctx.chat.type !== 'private'`), passed on as a
  generic "audience is not private" option through `sendMessage` → `run` → the HR tool binding.
- Tool text: a short line in the user's language — whose payslip, which month, "file attached" — no figures.
  Naming the employee is my call: an admin already sees the names; in a shared conversation other members
  then see that a payslip of that person was requested, but never its content.

## Delivery

- `ai-chat.service`: copies the collector into `assistantMessage.metadata.payslips` (only ids and periods).
- Web (`MessageBubble`): when `metadata.payslips` is present, renders one button per entry
  ("Payslip 2026-11", "All payslips 2026-11"); click downloads via the existing routes with the caller's
  auth (blob download, the filename from `Content-Disposition`). 404/403 → inline "not available for your
  account" (a member seeing an admin's shared answer). i18n en/pl/ru.
- Telegram (`ai-chat-router`): private chat → for each entry render via `HrService` with the linked user's
  id and `replyWithDocument`. In a group the tool already refused (above), so there are no entries; the
  router still sends files only when `ctx.chat.type === 'private'` (defence in depth). A failed render → a
  localized error line, logged by error kind only.
- The agent also gets the payslip back as metadata only; the LLM never sees amounts (the tool does not read
  them).

## Constraints

- Every HR read goes through `resolveHrAccess`; a member never gets employer-side figures (already in
  `downloadPayslip`).
- Logs: tool name, record count, error kind; never names, amounts, PESEL.
- Tests: tool resolution cases above, metadata copy, web button + 404 path, Telegram private vs group.
- Docs: CLAUDE.md HR line, CHANGELOG.

## Left to the builder

- Exact collector type and where the per-run HR tool is built (mirror the AI Budget binding).
- Button styling (follow existing chat card styles).
