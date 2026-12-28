# AI Chat Agent

## What this is
The core product feature: a LangGraph-based AI accounting assistant with 100 tools when HR and KSeF services are available (plus 22 AI Budget tools when connected: expenses, receipt lines and prices, projects, incomes, debts, shopping lists and savings goals; see `docs/AI_BUDGET_INTEGRATION.md`). Users interact via the web chat UI or Telegram. The agent auto-detects language (pl/en/ru), calls wFirma APIs as needed, and streams replies back to the client.

## Entry points
- `packages/api/src/services/ai-chat/ai-chat.service.ts` — `AIChatService`; a **thin orchestrator** exposing `processMessage()`, `getConversations()`, `getMessages()`. Delegates the actual work to the three pieces below.
- `packages/api/src/services/ai-chat/langgraph-agent-runner.ts` — `LangGraphAgentRunner`; builds and runs the `StateGraph` (model selection, tool binding, agent → tools loop). This is where the LLM agent logic lives (extracted out of `AIChatService`).
- `packages/api/src/services/ai-chat/conversation-repository.ts` — `ConversationRepository`; Prisma-based conversation/message CRUD plus owner / org-shared access control.
- `packages/api/src/services/ai-chat/tts-integration.ts` — `TTSIntegration`; post-processes replies for TTS and tracks audio cost.
- `packages/api/src/services/ai-chat/tools/` — all LangChain tool definitions (one file per domain)
- `packages/api/src/services/ai-chat/formatters/` — markdown formatters that turn wFirma API responses into readable AI replies
- `packages/api/src/services/ai-chat/constants.ts` — system prompt template
- `packages/api/src/services/ai-chat/prompt-fragments.ts` — injectable prompt fragments (memory, tax calendar)
- `packages/api/src/routes/ai-chat.routes.ts` — `/api/ai-chat/*` endpoints

## Key concepts
- **LangGraph StateGraph** — conversation loop is a `StateGraph` with `MessagesAnnotation`; agent node → `ToolNode` → back to agent until no tool calls remain.
- **Tool categories** — `invoice`, `contractor`, `expense`, `payment`, `declaration`, `document`, `ledger`, `taxregister`, `term`, `vehicle`, `hr`, `ksef`, `biala-lista`, `company`, `financial`, `user`, `tax-calendar`.
- **Locale auto-detect** — `detectLocale()` inspects the last user message; formatters use `Locale` to return pl/en/ru markdown.
- **Per-user LLM** — each user may specify their own OpenAI API key and preferred model (GPT-6 Luna, GPT-6 Sol, Gemini); falls back to platform default.
- **Retired models** — OpenAI switches off GPT-4o and GPT-4.1 on 2027-01-14 (AIA-172). `resolveChatModel` replaces a stored one with the provider default before the call, so no data migration is needed. GPT-6 rejects `max_tokens`, and `temperature` unless reasoning is off: use `gpt6Params`.
- **Speech** — `TTSService` reads answers with `gpt-audio-1.5`, in parts of about 300 characters. It is a chat model, so a part whose transcript differs from the text is read again and then fails; auto-play answers stay text.
- **Title generation** — conversation title is auto-generated from the first message using a fast LLM call (`generateTitleFromMessage`).
- **LangSmith tracing** — every `processMessage` call is wrapped with `traceable()` for observability.
- **LangSmith reads** (`services/langsmith/langsmith-runs.client.ts`) — cost pages query the v2 REST API directly, not the SDK: trace redaction subclasses the installed SDK client, so an SDK bump is a separate job. Always send `min_start_time` (v2 defaults to the last 24 hours; max window 401 days). A failed read throws `LangSmithUnavailableError` and is shown as unknown (`null` / "—"), never as zero.
- **TTS integration** — `TTSIntegration` post-processes AI replies to strip markdown before TTS synthesis.
- **Memory injection** — `AIMemoryService` injects persistent facts into the system prompt before each request.

- **Tax data per year** — `ai-chat/tax-data.ts` holds one section per year; the prompt gets the current year plus the next and previous ones when known (falls back to the latest known year and says so). Add a new year when its figures are published; payroll figures are separate (`services/hr/tax-config.ts`).
- **Current date** — `getSystemPrompt` appends today's Warsaw date (after the stable fragments, before memory) so relative periods ("last month") resolve correctly.

## Eval (prompt and tool changes)
`packages/api/scripts/chat-eval/` runs ~30 PL/RU/EN cases against a real model with the production system prompt and tool schemas; tool calls are answered from fixtures (no wFirma/DB/Redis). It scores tool choice, date arguments, extra calls, no-tool knowledge answers, numbers and answer language, and records tokens and approximate cost.

```bash
# key from the environment or packages/api/.env (OPENAI_API_KEY / GOOGLE_API_KEY)
npm run eval:chat -w packages/api -- --model gpt-6-luna --repeat 3 --out before.json
npm run eval:chat -w packages/api -- --compare before.json after.json
```

Run it before and after any change to the prompt or tool descriptions. Writing rules: state the goal and the reason, no "double-check"/"cross-reference" rituals and no IMPORTANT/MUST/CRITICAL emphasis (they add calls and tokens without accuracy). Input tokens are dominated by tool schemas (~28k per question with gpt-4o), not by the prompt text.

## Cross-references
- Talks to: `wfirma-integration` via `WFirmaServiceFactory` (tools call wFirma services)
- Talks to: `ai-memory` — reads memory for system prompt, triggers extraction after reply
- Talks to: `ksef` — `ksef.tools.ts` calls `KSeFService`
- Talks to: `hr` — `hr.tools.ts` calls `HRService`
- Used by: `api-backend` route `/api/ai-chat/message`
- Used by: `telegram-bot` which calls `processMessage` for each Telegram message

## Where to look first
`packages/api/src/services/ai-chat/ai-chat.service.ts` method `processMessage()` to see how the orchestrator wires `ConversationRepository` + `LangGraphAgentRunner` + `TTSIntegration`, then `packages/api/src/services/ai-chat/langgraph-agent-runner.ts` for the agent loop itself; `packages/api/src/services/ai-chat/tools/contractor.tools.ts` as the canonical tool example.
