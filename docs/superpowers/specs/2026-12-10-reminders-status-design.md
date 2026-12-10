# Reminders: status, applicability, custom reminders, auto-paid — design

Date: 2026-12-10. Status: draft for approval.

## Intent

Tax reminders today are a read-only list that is the same for every user. Users need a
reminders list they can act on:

- mark a deadline done / not done;
- say a kind of deadline does not apply to them (e.g. CIT for a sole trader) so it stops
  showing and stops notifying;
- add their own reminders ("pay rent on the 20th");
- have tax deadlines tick themselves off when the tax is actually paid.

The user originally asked for status to follow wFirma declaration statuses. The wFirma API
does not expose them (checked against the full module list at doc.wfirma.pl, 2026-12-10):
`declaration_body_jpkvat` / `declaration_body_pit` only return a freshly generated XML; there
is no sent / UPO / paid state, and there are no ZUS or CIT modules. `terms` (terminarz) has no
done field either. The user chose: **manual marking + automatic "paid" from payments**.

## Goals

1. Per-occurrence status for every tax deadline: open / done (manual) / paid (auto).
2. "Not applicable to me" per deadline kind (rule), hiding all its future and past occurrences.
3. Custom reminders stored in our DB: title, date, optional monthly repeat, done per occurrence.
4. Auto-mark "paid" from the AI Budget company-account mirror; suggest when unsure.
5. Notifications (Web Push + Telegram) skip done/paid/not-applicable items and include custom
   reminders.
6. Same actions available in the UI (chat sidebar list + dashboard) and in the AI chat.

## Non-goals

- Assigning reminders to team members ("assigned to me"). Deferred; statuses are stored at
  company scope so it can be added later without migration of meaning.
- Writing reminders into wFirma terminarz, or two-way sync with it.
- Detecting declaration *filing* (not possible via wFirma API).
- Parsing bank statements other than the AI Budget company-account mirror.

## Anti-goals (would make this a failure even if it works)

- A deadline marked paid from the wrong payment (e.g. a PIT-4 transfer ticking VAT-7). When
  unsure, suggest; never auto-mark on ambiguous evidence.
- Auto-match silently re-marking something the user explicitly un-marked.
- Private / other-business AI Budget data used for matching or stored (only the company
  mirror, per the AI Budget rules in CLAUDE.md).
- Users missing a real deadline because a kind was auto-hidden without them saying so.
  Auto-detected "probably not applicable" is only a suggestion.

## Constraints

- Tax deadline ids are already stable: `TaxCalendarService` builds
  `${slug(name)}-${YYYY}-${MM}-${statutoryDD}` (e.g. `vat-7-2026-12-25`) from the rule's
  statutory month, *not* the shifted date (31 Jan on a weekend → date 2 Feb, id still `-01-31`).
  Status rows key on this id. Windows and matching always use the deadline's `date`.
- Calendar rules stay hard-coded in `TaxCalendarService`; this feature is a layer over it.
- AI Budget: only `getCompanyAccount` / the mirror (`AiBudgetExpense`), never live private data.
- Existing reminder channels and their settings (`pushRemindersEnabled`/`LeadDays`,
  `TelegramLink.reminderEnabled`/`LeadDays`) keep working unchanged for users who do nothing.
- i18n en/pl/ru for all new UI and notification text; AI tool output localized as usual.

## Approaches considered

- **A. Status layer over the existing calendar (chosen).** Calendar keeps generating deadlines;
  small tables hold per-occurrence status, per-rule opt-outs and custom reminders; results are
  merged at read time. Little code, calendar changes stay in one place.
- **B. Materialize every reminder occurrence as a row per user.** Simpler queries, but every
  calendar change (holidays, new forms) needs regenerating rows for all users. Rejected.
- (For auto status) **wFirma declaration status** — not available in the API, so not an option.
  **Manual only** — rejected by the user in favour of manual + paid.

## Design

### Scope (who a status belongs to)

`ownerScope` = the user's `organizationId` when `orgMembershipStatus = active`, otherwise the
user id. Tax deadline statuses and rule opt-outs use this scope, so company colleagues share
"done" and "not applicable". Custom reminders are personal (owned by the user) — my call: a
personal "pay rent" note should not appear for colleagues.

### Data (Prisma, new)

- `ReminderStatus` — `scopeType` (user|organization), `scopeId`, `itemKey` (tax deadline id, or
  `custom:<reminderId>:<YYYY-MM-DD>`, or `wfirma-term:<termId>:<YYYY-MM-DD>`), `status`
  (done|paid|suggested|open), `source` (manual|ai_budget), `evidence` (json: expense id,
  amount, date, matched text — no other payment data), `setByUserId`, timestamps. Unique on
  (scopeType, scopeId, itemKey). "Not done" = no row (manual un-mark deletes the row, except
  when it un-marks an auto `paid`, which becomes an `open` row remembering the rejected expense so the matcher never
  re-applies that evidence).
- `ReminderRuleOptOut` — scope + `ruleKey`, `setByUserId`. Unique on (scope, ruleKey).
  Opt-out works on **kind groups**, not raw slugs (my call — a sole trader hides "CIT" once,
  not CIT and CIT-8 separately): `vat-7`, `vat-ue`, `zus`, `pit-4` (PIT-4 + PIT-4R),
  `pit-8ar` (monthly + annual), `pit-11`, `cit` (CIT + CIT-8). The mapping slug → group lives
  next to `TAX_DEADLINE_RULES`.
- `ReminderHint` — scope + `hintKey` (e.g. `not-vat-payer`) + `dismissedAt`; makes one-time
  hints one-time.
- `CustomReminder` — `userId`, `title` (≤120), `note?` (≤500), `date` (first occurrence),
  `repeat` (none|monthly), `deletedAt?`. Monthly repeat on day > month length falls on the
  month's last day; no weekend/holiday shifting (my call: personal reminders fire on the date
  the user picked). Deleting is soft; status rows of a deleted reminder are left (harmless,
  never listed). Editing a repeating reminder's date keeps statuses of occurrences already
  past and drops none (keys carry the occurrence date).

### Merged reminders list (API)

`GET /api/reminders?from&to` returns one list of items, each:
`{ key, kind: tax|custom|wfirma_term, ruleKey?, title, description?, date, status:
open|done|paid|suggested, statusSource?, evidence?, urgency, daysUntil, canOptOut }`.
Window default: 31 days back (to show overdue open items) to 45 days ahead. Opted-out rules are
excluded; `?includeHidden=true` returns them flagged, for the settings view.

Mutations (all scoped as above, auth required, Zod-validated):
- `PUT /api/reminders/:key/status` `{ status: done|open }` (also accepts a pending suggestion).
- `POST /api/reminders/:key/dismiss-suggestion`.
- `PUT /api/reminders/rules/:ruleKey/opt-out` / `DELETE` same to undo.
- `POST/PATCH/DELETE /api/reminders/custom[/:id]`.

wFirma terms appear as `kind: wfirma_term` when wFirma is connected (read via the existing
term service, cached as today); they can be marked done; failures to reach wFirma just omit them.
Terms are company data, so their statuses use the company scope; they cannot be opted out
(not a kind). If a term's date is changed in wFirma its old status no longer applies — accepted:
the user sees it as open again.

Overdue open items are listed for 31 days after their date, then drop off (my call). The old
`GET /api/tax-calendar/upcoming` keeps its current behaviour (7 past days) for compatibility.

**Tax period of a deadline** (needed for matching, not stored today): monthly rules cover the
previous month (VAT-7, VAT-UE, PIT-4, PIT-8AR monthly, CIT, ZUS on month M → period M-1);
annual rules (PIT-4R, PIT-8AR annual, PIT-11, CIT-8) cover the previous year. Add a
`periodOf(deadline)` helper next to the rules.

The existing `GET /api/tax-calendar/upcoming` and dashboard merge keep working; the dashboard
switches to the new list (it already merges terms + tax).

### Auto "paid" matcher

Runs after each AI Budget company-account sync (existing 15-min job) and once daily, for
scopes with a connected company account. For an organization scope the input is the union of
the company-account mirrors of its active members, de-duplicated by (accountId, externalId);
"one expense → at most one deadline" is enforced per scope (my call). Considers company-mirror expenses dated from 35 days
before to 30 days after each open tax deadline of the last 60 days / next 30 days.

Match rules, strongest first:
1. **Tax micro-account transfer with form symbol**: text (merchant + description) contains a
   form symbol of the rule (`VAT-7`/`VAT7`/`JPK`, `PIT-4`, `PIT-8AR`, `CIT`, `VAT-UE`…) and,
   if the micro-account title carries a period (`/OKR/` code: two-digit year + `M` + month,
   e.g. `26M11`, or `R` for a year, e.g. `25R`), it must equal `periodOf(deadline)` → `paid`.
   A period that disagrees blocks the match.
2. **ZUS transfer**: text matches ZUS (`ZUS`, `Zakład Ubezpieczeń Społecznych`, `DRA`) within
   the window of the monthly ZUS deadline → `paid` (only one ZUS deadline per month exists).
3. **Tax-office transfer without a symbol** (`Urząd Skarbowy`, `mikrorachunek`, `US `) →
   `suggested` for the nearest open US-type deadline, shown as "Looks like payment of VAT-7 —
   mark as paid?". Never auto-`paid`.
One expense satisfies at most one deadline, across runs too: an expense already stored as
evidence of a `paid`/`suggested` row is never matched again, and deadlines that are already
closed (`done`/`paid`) or have aged out of the write window still compete for payments
(nearest wins) without being written, so a payment nearest an already-closed deadline is never
handed to the next month's one. Monthly `CIT` never matches `CIT-8`/`CIT8` text (that is the
annual return). Evidence previously dismissed is skipped. Matching
is pure functions over (deadlines, expenses) so it is unit-testable with fixtures.

Results are stored, not recomputed per read: the matcher writes `paid` rows, and suggestions
as rows with status `suggested` (enum `done|paid|suggested|open`; `open` rows exist only to remember rejected evidence in `dismissedExpenseIds`). Confirming a
suggestion turns it into `paid` with source `ai_budget` and its evidence; "Not this" turns it
into `open` with the expense id remembered as rejected. A manual "done" always wins over a later match.

### Applicability suggestions

When wFirma reports `vatPayer = false` (existing company-info lookup, evaluated by the list API
and returned as `hints: [...]`), the UI shows a one-time hint "Your company is not a VAT payer —
hide VAT reminders?". Dismissing or accepting writes `ReminderHint`. Nothing is hidden without
the user confirming.

### Notifications

`TaxDeadlineReminderService` (Telegram + Web Push) moves from the global calendar to the
per-scope merged list: send items due in exactly `leadDays` whose status is `open` (not done,
paid or suggested-and-accepted) and whose rule is not opted out; include custom reminders and
their monthly repeats (same "due in exactly `leadDays`" rule). Each user keeps their own lead
days; statuses are read at send time, so a colleague's earlier "done" suppresses the push.
Daily run and the day-level dedupe stay as they are.

### UI

- **Chat sidebar list** (`TaxDeadlineNudges`, also the mobile drawer): each row gets a checkbox
  (done / undo), a "⋯" menu with "Not applicable to me" (rule-level, with an "applies to all
  future <form>" confirmation line) and, for custom items, edit/delete. Paid items show a
  "paid ✓" badge with the evidence on tap; suggested items show the suggestion with
  "Confirm" / "Not this". A "+ Reminder" button opens a small form (title, date, repeat
  monthly). Done/paid items collapse under "Done (n)". Clicking the title still asks the AI
  about the deadline, as today.
- **Dashboard** `TaxDeadlines` widget uses the same list and row actions.
- **Hidden kinds** can be restored from the same "⋯" menu area ("Hidden: CIT, CIT-8 — show").
- Mobile-first: rows must fit 390 px (see recent layout fixes).

### AI chat tools

- `get_reminders` (replaces the model's need to combine `get_tax_deadlines` + `get_terms` for
  "what reminders do I have") — returns the merged list with statuses.
- `set_reminder_status` (done/open), `add_reminder` (custom, our DB), `set_reminder_applicable`.
- `add_term` stays for explicit wFirma terminarz requests; the tool descriptions steer
  "remind me…" to `add_reminder`.

## Left to the builder

Table/column naming, the exact form-symbol and ZUS regexes (with fixtures from real titles),
caching of the merged list, how the settings view for hidden kinds looks, migration naming,
and test layout. Docs: update `docs/wiki/tax-reminders.md` and CLAUDE.md key services.
