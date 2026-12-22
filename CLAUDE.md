# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Accounting AI Agent - full-stack monorepo for AI-powered accounting automation with Polish wFirma system integration. Features AI chat (Claude/GPT-4 via LangGraph), wFirma API integration with caching, OAuth authentication.

## Commands

```bash
# Development (starts both API and Web)
npm run dev

# Build all packages
npm run build

# Test all packages
npm run test

# Lint all packages
npm run lint

# Database
npm run prisma:generate    # Generate Prisma client
npm run prisma:migrate     # Run migrations
npm run prisma:studio      # Open Prisma GUI

# Docker
npm run docker:up          # Start PostgreSQL + Redis
npm run docker:down        # Stop services

# Single package commands
npm run dev --filter=@accounting-ai-agent/api
npm run test --filter=@accounting-ai-agent/web

# E2E tests (from packages/web)
npm run test:e2e

# Chat agent eval (real model, fixture tools; run before/after prompt or tool changes)
npm run eval:chat -w packages/api -- --model gpt-6-luna --out before.json
```

## Architecture

### Monorepo Structure (Turbo)
- `packages/api` - Express.js backend (TypeScript, Prisma, Redis)
- `packages/web` - Next.js 15 frontend (React 19, Tailwind, Zustand)

### Backend Layers (packages/api/src/)
```
routes/      → controllers/      → services/      → Prisma/Redis
             HTTP handlers        Business logic   Data access
```

### Key Services
- **WFirmaIntegrationService** - wFirma API calls with retry logic
- **WFirmaCacheService** - PostgreSQL caching layer (TTL-based)
- **AIChatService** - Thin orchestrator for AI chat; delegates to `LangGraphAgentRunner` (LangGraph single agent, 64 domain tools — up to 94 with HR + KSeF), `ConversationRepository` (Prisma CRUD + access control), and `TTSIntegration` (audio + cost tracking)
- **LangGraphAgentRunner** - Builds and runs the LangGraph `StateGraph` (agent → tools loop), model selection, tool binding
- **AIMemoryService** - Persistent cross-session AI context memory (CRUD + prompt injection)
- **AIMemoryExtractionService** - Fire-and-forget memory extraction from conversations (pattern-based, zero LLM cost)
- **AuthService** - JWT + OAuth (Google); HTTP layer split into AuthCore/OAuth/Token/Profile controllers
- **TTSService** - Text-to-speech via OpenAI `gpt-audio-1.5` (a recording is used only when its transcript matches the text)
- **OrganizationService** - Company grouping with admin/member roles and membership approval
- **TelegramBotService** - Telegraf chatbot orchestrator; account linking via 6-digit codes. Delegates to sub-modules: `AIChatRouter` (text → AIChatService), `OcrFlowHandler` (photo → receipt OCR → expense), `TelegramRateLimiter` (Redis-backed per-user limits)
- **TaxDeadlineReminderService** (`services/notifications/`) - Hourly scheduler (started in `index.ts`) that proactively notifies users about upcoming Polish tax deadlines and custom reminders (reads the due, still-open items from `RemindersService`; skips done/paid/opted-out) via Telegram DM and Web Push (`PushNotificationService`); each channel runs only when available; deduped per day via Redis
- **RemindersService** (`services/reminders/`) - Status layer over `TaxCalendarService`: merges statutory deadlines, custom reminders and wFirma terms into one list with status (open/done/paid/suggested), per-scope (organization when membership active, else user) opt-outs by rule group, and a one-time not-VAT-payer hint; actionable inside chat answers (web list under the last reminder answer, Telegram ✅/↩️ buttons in private chats); REST in `routes/reminders.routes.ts` (`/api/reminders/*`), AI tools in `ai-chat/tools/reminder.tools.ts`. See `docs/wiki/tax-reminders.md`
- **ReminderPaymentSync** (`services/reminders/`) - Marks tax deadlines `paid` (or `suggested`) by matching AI Budget company-account mirror expenses via the pure `payment-matcher.ts`; runs after each 15-min AI Budget company sync and daily from the reminder scheduler
- **PushNotificationService** (`services/notifications/`) - Web Push via VAPID (`web-push`); stores `PushSubscription` rows, prunes dead endpoints (404/410), disabled when VAPID_* unset; routes in `routes/push.routes.ts` (`/api/push/*`)
- **ReceiptExpenseService** (`services/ocr/`) - Web chat receipt photo → OCR → expense; parsed receipt cached in Redis (10 min TTL), shared by `routes/ocr.routes.ts` (`/api/ocr/receipt`, `/:ocrId/expense`, `/:ocrId/cancel`)
- **ReferralService** - Referral program with Stripe credit rewards and coupon discounts
- **AiBudget\*** (`services/ai-budget/`) - AI Budget Assistant integration: OAuth+PKCE connection (`AiBudgetOAuthService`, `AiBudgetTokenManager` with refresh lock), account labels (`AiBudgetAccountsService`), company-only mirror sync (`AiBudgetSyncService` + 15-min job), live encrypted <=300 s reads for other accounts (`AiBudgetLiveService`), reconciliation against wFirma, chat tools (`AiBudgetChatFactory`; receipt lines/prices, projects, incomes, debts, shopping lists and goals via `AiBudgetExtrasService`, live-only, never stored; a grant missing a newer scope shows `missingScopes` and needs a reconnect). See `docs/AI_BUDGET_INTEGRATION.md`
- **FinancialStatementService** (`services/financial-statements/`) - Upload of e-sprawozdanie finansowe XML (micro-entity `JednostkaMikro` only for now; mała/inna are rejected with `unsupported_format`) and of the wFirma interim RZiS XLSX (`interim-rzis-parser.ts`, stored with `kind = interim`; any period is stored, `get_current_result` uses the year-to-date rows): `statement-parser.ts` (safe XML parse, line tree, key metrics, zł normalization), per-scope (organization/user) storage in `FinancialStatement` keyed by NIP + period, prior-year consistency warnings; REST in `routes/financial-statement.routes.ts` (`/api/financial-statements`), read-only AI tools in `ai-chat/tools/financial-statement.tools.ts` (`list_/get_/compare_financial_statements`, `get_current_result`). See `docs/FINANCIAL_STATEMENTS.md`
- **YearResultService** (`services/year-result/`) - Answers "how much did I earn this year" from the best available source, stopping at the first with data: interim RZiS → wFirma KPiR → wFirma documents (net sales − booked expenses) → own data (our KSeF invoices + AI Budget company-account expenses) → ask the user; each level fails soft. "wFirma connected" = the user's own credentials (the factory otherwise falls back to the env default account). AI tool `estimate_year_result` labels source and confidence. `SalaryCostsService` (same folder) answers salary / board-remuneration (uchwała) questions: interim RZiS line B.III → HR module payroll → KPiR salaries (HR first for board remuneration); AI tool `get_salary_costs`
- **AccountDeletionService** (`services/account-deletion/`) - Self-service account deletion (`DELETE /api/users/me`, Google Play requirement): typed email (+ password) confirmation, 409 `org_admin_has_members` for a sole admin with members, Stripe subscription cancelled first (502 aborts with nothing deleted), purge of personal data, anonymized User row (`deletedAt` set; auth middleware/refresh/login reject it); the last active member takes the organization with them; public page `/delete-account`. See `docs/ACCOUNT_DELETION.md`
- **TaxCalendarService** - Polish statutory tax deadlines (VAT, CIT, PIT, ZUS, PCC, dividends) with weekend/holiday shifting

### Frontend Structure (packages/web/src/)
- `app/` - Next.js App Router pages (`app/hr` = HR section: admin tabs or a member's own payslips, `components/hr/`)
- `components/` - React components (chat/, auth/, ui/)
- `contexts/` - React contexts (Auth, Locale, TTS)
- `hooks/` - Custom hooks (useChat, useAuth, useTextToSpeech, useVoiceDictation)
- `i18n/` - Translations (en, pl, ru)
- `lib/api/` - Axios API client

### Database
PostgreSQL with Prisma ORM. Key models: User, AIConversation, Organization, TelegramLink, WFirmaCache, WFirmaInvoice, WFirmaCustomer, AIMemory, AIToolUsage, Referral.

## Tech Stack

**Backend:** Node.js 18+, Express, TypeScript, Prisma, Redis, LangChain/LangGraph, Telegraf, Zod, Winston
**Frontend:** Next.js 15, React 19, Tailwind CSS, React Query, Zustand, next-intl
**Infrastructure:** Docker Compose, Turbo, GitHub Actions

## Environment

API requires `.env` with: DATABASE_URL, REDIS_URL, JWT_SECRET, WFIRMA_* credentials, TELEGRAM_CHATBOT_TOKEN (optional)
Web Push (optional, push disabled when unset): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (`mailto:` or https URL); see `docs/PWA_AND_PUSH.md`
AI Budget integration (optional, feature hidden when incomplete): AI_BUDGET_CLIENT_ID, AI_BUDGET_CLIENT_SECRET, AI_BUDGET_API_URL, AI_BUDGET_AUTHORIZE_URL, plus BACKEND_URL (= https://api.eksiegowyai.pl in prod; the redirect URI is `${BACKEND_URL}/api/integrations/ai-budget/callback`), FRONTEND_URL and CREDENTIALS_ENCRYPTION_KEY; needs Redis >= 6.2 (GETDEL)
Web requires `.env.local` with: NEXT_PUBLIC_API_URL

## Key Patterns

- Google Play app = Trusted Web Activity in `android/` (package `pl.eksiegowyai.twa`, opens `/chat?source=twa`); `/.well-known/assetlinks.json` from runtime env `ANDROID_TWA_SHA256_FINGERPRINTS`; `usePlayApp()` (`lib/play-app.ts`, sessionStorage flag, never localStorage since TWA shares Chrome storage) hides every price/checkout/billing-portal/upgrade CTA in the Play app unless the app build has the EEA alternative billing bridge (`billing=alt1`, `AltBillingActivity`) and `/api/billing/play-alt/status` is enabled; then checkout goes through the native bridge and every Stripe payment/renewal/refund is reported to Google within 24 h (`services/play-billing/`, `docs/GOOGLE_PLAY_ALT_BILLING.md`); upload keystore never in git. See `docs/GOOGLE_PLAY.md`
- PWA: `public/sw.js` is non-caching (only `/offline.html` fallback for navigations + push/notificationclick handlers); registered in production only; notification permission is requested only on an explicit user click (`usePushNotifications`), never on load
- Receipt card status machine: `pending → added | cancelled | expired`; transitions are guarded (only from `pending`, otherwise 409 `not_pending`) so terminal states are never overwritten and double taps cannot create duplicate expenses
- Singleton services via `*.instance.ts` files
- Zod validation on both frontend and backend
- wFirma responses cached in PostgreSQL with configurable TTL
- AI tools return localized markdown (auto-detect user language)
- Protected routes via AuthContext + JWT middleware
- Text-to-speech via Web Speech API or OpenAI TTS (TTSContext, useTextToSpeech hook)
- Voice input via Web Speech Recognition API (useVoiceDictation hook)
- OpenAI TTS: higher quality voices (Nova, Alloy, Echo, etc.) when user has OpenAI key
- AI Context Memory: persistent cross-session memory injected into system prompt (categories: business_fact, frequent_entity, user_preference, workflow_pattern)
- Memory extraction is fire-and-forget after each AI response (zero LLM cost — pattern-based only)
- Organizations: users grouped by company name, org-level roles (admin/member), membership approval flow
- HR access: every HR read/write goes through `resolveHrAccess` (`services/hr/hr-access.ts`) — org admin sees all org HR records, a member only the card linked to them (read-only), no org = own personal records; not-visible = not found, member writes = 403 `hr_admin_only`
- HR wFirma import (`services/hr/wfirma-import/`): pure `planner.ts` + `HrImportService`; wFirma payroll wins over our calculation and is read-only (`hr_wfirma_record`); tax/ZUS null = "not in the file", never 0; ambiguous names are held for the admin, never guessed; held rows never store PESEL
- HR payroll checks (`services/hr/checks/`): pure `detector.ts` computes items with stable keys; `HrCheckState` stores only dismissals, reconciliation mutes and notification marks (never items); imports record re-import changes and covered periods at write time; admins (or the JDG owner) only; no amounts in logs, chat tool text or notifications
- HR payslip PDF (`services/hr/payslip/`): pure `view.ts` + pdfkit `render.ts` (fonts from `services/pdf/fonts.ts`); employer cost only for callers who can write the record; NIP from `Organization.nip` (org) or KSeF (personal); null → "brak w pliku" (wFirma) / "—" (ours), never 0; no PESEL, bank account or names in files; chat `get_payslip` (`services/hr/payslip/lookup.ts` + `ai-chat/tools/hr-payslip.tool.ts`) only attaches record ids/periods to `metadata.payslips` (web download buttons, Telegram documents in private chats only; in a group the tool refuses before any lookup); names matched only among cards the caller can write
- Shared conversations: org members share AI chats, real-time polling (5s messages, 10s list)
- Telegram bot: AI chat via Telegraf, account linking via 6-digit Redis codes
- AI Budget: company/private never mix. Only the company account is stored (mirror); private/other-business data is live, encrypted in Redis for <=300 s, never logged or put in AI memory; resolve the company only via `getCompanyAccount`; never call `/oauth/revoke` except on user disconnect
- Referral program: unique 8-char codes, Stripe credit for referrer (max 10/year), 20% coupon for referred, 7-day revocation window
- Reminders = status layer over the statutory tax calendar (stable item keys, never regenerated rows); a deadline is auto-marked paid only on unambiguous evidence, otherwise it is only "suggested" for the user to confirm - never auto-paid on ambiguous evidence

## Documentation

Detailed docs in `packages/api/docs/` (API.md, ARCHITECTURE.md, AUTH_API.md)
Feature docs: `docs/ORGANIZATIONS_AND_SHARING.md`, `docs/WFIRMA_INTEGRATION.md`, `docs/AI_BUDGET_INTEGRATION.md`, `docs/STRIPE_SETUP.md`, `docs/REFERRAL_PROGRAM.md`, `docs/PWA_AND_PUSH.md`, `docs/FINANCIAL_STATEMENTS.md`, `docs/GOOGLE_PLAY.md`
Service docs: `packages/api/src/services/README.wfirma.md`, `README.cache.md`, `README.tts.md`

## Claude Code Subagents

Specialized subagent configurations for different development tasks are available in `.claude/agents/`:

| Agent | File | Purpose |
|-------|------|---------|
| **api-service** | `.claude/agents/api-service.md` | Backend development (Express, TypeScript, Prisma) |
| **frontend** | `.claude/agents/frontend.md` | Frontend development (Next.js 15, React 19, Tailwind) |
| **wfirma** | `.claude/agents/wfirma.md` | wFirma API integration specialist |
| **langgraph** | `.claude/agents/langgraph.md` | LangGraph/LangChain AI agent development |
| **test-runner** | `.claude/agents/test-runner.md` | Testing (Jest, Vitest, Playwright) |
| **prisma** | `.claude/agents/prisma.md` | Database operations (Prisma ORM, PostgreSQL) |
| **code-simplifier** | `.claude/agents/code-simplifier.md` | Code refactoring for clarity and maintainability |
| **security** | `.claude/agents/security.md` | Application security: auth, validation, secrets, OWASP, AI/tool safety, deps |

### Using Subagents

Reference the agent file when asking Claude Code for specialized help:

```
@.claude/agents/langgraph.md Create a new agent for expense tracking
@.claude/agents/wfirma.md Add invoice download functionality
@.claude/agents/prisma.md Add a new model for recurring transactions
```

Each agent contains domain-specific context, patterns, and examples to guide development in that area.

## Claude Code Agent Teams (Experimental)

Agent Teams spawn **independent Claude Code instances** that work in parallel with shared task lists and inter-agent messaging. Unlike subagents (which run within a single session), teammates have their own context windows and can communicate directly.

### Enabling

Enabled via `.claude/settings.json` (`env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`). Teams are created through natural language prompts.

### Teams vs Subagents

| | Subagents (`@.claude/agents/*.md`) | Agent Teams |
|---|---|---|
| **Context** | Shared with main session | Independent per teammate |
| **Communication** | Report back to caller only | Teammates message each other |
| **Best for** | Single-domain tasks | Multi-layer collaborative work |
| **Example** | `@prisma.md Add Employee table` | `Create team to add HR module` |

### Recommended Team Structures

#### 1. Full-Stack Feature (6 members)

**Use for**: New features spanning backend + frontend + AI tools + database.

```
Create an agent team with:
- Team Lead: coordinate architecture, review integration
- Backend Developer: services and routes in packages/api/src/
- Database Specialist: Prisma schema and migrations
- LangGraph AI Developer: AI tools and formatters in packages/api/src/services/ai-chat/
- Frontend Developer: React components and hooks in packages/web/src/
- Test Engineer: unit, integration, and E2E tests
```

**Example** (invoice approval workflow):
```
Create a full-stack feature team to add invoice approval workflow:
- Team Lead: design architecture, coordinate integration
- Backend: create ApprovalService in packages/api/src/services/, add routes
- Database: add approval_status, approver_id fields to Prisma schema, run migration
- LangGraph: create approval tools in packages/api/src/services/ai-chat/tools/approval.tools.ts,
  formatter in formatters/approval.formatter.ts (follow contractor.tools.ts pattern)
- Frontend: ApprovalButton component, useApproval hook in packages/web/src/
- Test: test service, API routes, and UI components
```

#### 2. wFirma Integration Module (7 members)

**Use for**: Adding new wFirma module (service + tools + formatters + routes + UI).

```
Create a wFirma integration team with:
- Team Lead: coordinate integration pattern
- wFirma API Specialist: service with retry logic and WFirmaCacheService integration
- LangGraph Tool Developer: AI tools with Zod schemas
- Formatter Developer: markdown formatters with pl/en/ru localization
- Backend Developer: routes and controllers with auth middleware
- Frontend Developer: React components and hooks
- Database Specialist: cache schema updates
```

**Example** (bank reconciliation):
```
Create a wFirma integration team to add bank statement reconciliation:
- Team Lead: coordinate, follow existing wFirma integration pattern
- wFirma Specialist: BankStatementService following packages/api/src/services/wfirma/invoice.service.ts
- LangGraph: tools in packages/api/src/services/ai-chat/tools/bank-statement.tools.ts
  (follow contractor.tools.ts pattern)
- Formatter: packages/api/src/services/ai-chat/formatters/bank-statement.formatter.ts
  (follow invoice.formatter.ts pattern)
- Backend: packages/api/src/routes/bank-statement.routes.ts (follow hr.routes.ts pattern)
- Frontend: BankReconciliation components in packages/web/src/components/
- Database: update Prisma schema, add cache type to WFirmaCache
```

#### 3. Bug Investigation (5 members)

**Use for**: Cross-layer debugging with competing hypotheses.

```
Create a bug investigation team with:
- Team Lead: coordinate debugging, analyze git history
- Backend Investigator: services, routes, API responses
- Frontend Investigator: React components, hooks, state management
- Database Investigator: data integrity, query performance, cache validity
- Test Engineer: reproduce bug, create failing test, verify fix
```

#### 4. Code Review (5 members)

**Use for**: Comprehensive PR review before merging.

```
Create a code review team with:
- Team Lead: review architecture and API design
- Code Simplifier: refactor for clarity (follow .claude/agents/code-simplifier.md patterns)
- Security Reviewer: auth, credentials, validation, Zod schemas
- Test Coverage Analyst: check test adequacy for all changed files
- Documentation Reviewer: CLAUDE.md, i18n files, service READMEs
```

### Tips

- Keep teams at 5-7 members; smaller teams coordinate faster
- Assign clear file ownership per teammate to avoid merge conflicts
- Reference existing files as patterns (e.g., "follow `contractor.tools.ts` pattern")
- Run `npm run test` and `npm run build` after team integration
- Use subagents for single-domain tasks, teams for multi-layer work
