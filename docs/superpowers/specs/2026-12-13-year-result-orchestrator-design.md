# Year result orchestrator: "how much did I earn this year"

## Intent
A user asking "how much did I earn this year" ("ile zarobiłem", "сколько я заработал") must always get a figure from the best source available, with a plain statement of how far to trust it. Today the assistant either answers from the wrong tool (gross invoices, AIA-141) or only returns the RZiS upload steps when no interim RZiS is stored (AIA-142, PR #194).

## Goals
- One server-side tool decides the source; the model only presents the result.
- Every answer names its source and confidence and what is missing.
- Never present an estimate as the accounting result; never report taxes or ZUS as unpaid.

## Non-goals
- Syncing incomes from the AI Budget business account (its public API exposes only expenses). Separate issue.
- Tax calculation (PIT/CIT due) from the estimate.
- Dashboard financial section (has its own placeholders).

## Anti-goals
- Extra wFirma calls when a better source already answered (wFirma usage counts against plan limits).
- Mixing private AI Budget accounts in: only the company account via `getCompanyAccount`.

## Approaches
- **A. Server-side orchestrator tool (picked).** Deterministic chain, one tool call, one labelled result.
- B. Prompt-driven chaining of existing tools: no code, but gpt-4o already failed to chain/choose correctly twice.
- C. Fetch every source and show a comparison: more wFirma calls and leaves the user to pick the right figure.

## Design
New tool `estimate_year_result({ year? })` in `services/ai-chat/tools/` (core logic in a pure, testable orchestrator service). It replaces `get_current_result` as THE tool for earnings/profit questions; `get_current_result` stays for explicit RZiS questions. Chain, stop at the first level that has data:

1. **Interim RZiS** (`FinancialStatementService.getLatestInterim`, org/user scope) → net result year to date, as-of date. Confidence: exact (accounting).
2. **wFirma KPiR** (`get_tax_registers` service, year) when wFirma is connected and the register has entries → income − expense incl. salaries. Confidence: exact for KPiR taxpayers (tax result, not accounting).
3. **wFirma documents** (`getFinancialData`, AIA-141) → net sales − net booked expenses. Confidence: estimate (no payroll, depreciation, ZUS, manual postings).
4. **No wFirma: own data** → sales/purchases from our KSeF records (`KSeFInvoiceStatus`, `direction`, gross only, accepted/sent, current year) plus AI Budget company-account expenses (mirror). Confidence: rough (gross, only documents that passed through us; bank outflows may include taxes/ZUS/VAT). Use whichever of the two exists; say which side is missing.
5. **Nothing** → result asks the model to ask the user for approximate revenue and costs (and offers the RZiS upload steps); the model computes from the answers and labels them as the user's own figures.

Result text (English for the model, which answers in the user's language): figure(s), source line, confidence line, "missing" line, as-of date where known, and the RZiS upload hint for levels 2–5.

Each level fails soft: an error or timeout in one level is logged and the chain moves on; the result says that source was unavailable.

Prompt fragment and tool descriptions point earnings/profit/"zarobiłem"/"заработал" questions to `estimate_year_result`; `get_financial_summary` stays for explicit sales/expense totals.

PR #194 (AIA-142) is closed in favour of this; its fallback instruction is not needed.

## Left to the builder
- Exact KSeF status filter and AI Budget date-range query shape.
- Caching: reuse existing caches (financial_v2, KPiR fetch has none; acceptable).
- Wiring of optional services into the tool factory (tool registered always; levels check availability).
