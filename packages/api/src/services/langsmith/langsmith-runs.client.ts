/**
 * Minimal reader for the LangSmith v2 REST API (AIA-171).
 *
 * LangSmith retires `POST /api/v1/runs/query` (the SDK's `Client.listRuns`) on 2027-02-15. The SDK that
 * replaces it is a major jump, and trace redaction (`ai-chat/trace-redaction.ts`) subclasses the installed
 * one. Sending traces is not affected by the retirement, so only the reads moved here.
 */

const PAGE_SIZE = 100;
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The API rejects a window over 401 days. */
export const MAX_WINDOW_MS = 400 * DAY_MS;

const SELECTS = [
  'ID', 'NAME', 'RUN_TYPE', 'START_TIME', 'END_TIME', 'ERROR', 'EXTRA', 'TAGS',
  'PROMPT_TOKENS', 'COMPLETION_TOKENS', 'TOTAL_TOKENS',
];

/** Selected fields of a v2 run. Empty fields may be null or left out of the JSON. */
export interface LangSmithRun {
  id: string;
  name?: string | null;
  run_type?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  error?: string | null;
  extra?: Record<string, any> | null;
  tags?: string[] | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
}

/** LangSmith could not be read, so the costs are unknown. Never report them as zero. */
export class LangSmithUnavailableError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'LangSmithUnavailableError';
  }
}

export interface LlmRunsQuery {
  start: Date;
  end: Date;
  filter?: string;
}

interface Page<T> {
  items?: T[] | null;
  next_cursor?: string | null;
}

export class LangSmithRunsClient {
  private readonly baseUrl: string;
  private projectId?: string;

  constructor(
    private readonly opts: { apiKey?: string; apiUrl: string; projectName: string; retryDelayMs?: number }
  ) {
    this.baseUrl = opts.apiUrl.replace(/\/+$/, '').replace(/\/api(\/v\d+)?$/, '');
  }

  /** Every LLM run started in [start, end), newest first. Throws LangSmithUnavailableError. */
  async listLlmRuns({ start, end, filter }: LlmRunsQuery): Promise<LangSmithRun[]> {
    if (start >= end) return [];
    // Always sent: without min_start_time the API silently returns the last 24 hours only.
    const min = new Date(Math.max(start.getTime(), end.getTime() - MAX_WINDOW_MS));
    const projectId = await this.resolveProjectId();

    const runs: LangSmithRun[] = [];
    let cursor: string | undefined;
    do {
      const page: Page<LangSmithRun> = await this.request('/api/v2/runs/query', {
        method: 'POST',
        body: JSON.stringify({
          project_ids: [projectId],
          run_type: 'LLM',
          min_start_time: min.toISOString(),
          max_start_time: end.toISOString(),
          selects: SELECTS,
          page_size: PAGE_SIZE,
          ...(filter ? { filter } : {}),
          ...(cursor ? { cursor } : {}),
        }),
      });
      if (!Array.isArray(page.items)) throw new LangSmithUnavailableError('LangSmith returned no run list');
      runs.push(...page.items);
      const next = page.next_cursor || undefined;
      if (next && next === cursor) throw new LangSmithUnavailableError('LangSmith repeated a page cursor');
      cursor = next;
    } while (cursor);
    return runs;
  }

  /** v2 takes project ids, not names. */
  private async resolveProjectId(): Promise<string> {
    if (this.projectId) return this.projectId;
    const page: Page<{ id?: string }> = await this.request(
      `/api/v2/sessions?name=${encodeURIComponent(this.opts.projectName)}`
    );
    const id = page.items?.[0]?.id;
    if (!id) throw new LangSmithUnavailableError(`LangSmith project "${this.opts.projectName}" not found`);
    this.projectId = id;
    return id;
  }

  private async request<T>(path: string, init: { method?: string; body?: string } = {}): Promise<T> {
    if (!this.opts.apiKey) throw new LangSmithUnavailableError('LANGCHAIN_API_KEY is not set');

    for (let attempt = 1; ; attempt++) {
      let failure: LangSmithUnavailableError;
      try {
        const res = await fetch(`${this.baseUrl}${path}`, {
          ...init,
          headers: { 'x-api-key': this.opts.apiKey, 'content-type': 'application/json' },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (res.ok) return (await res.json()) as T;
        // The project may have been recreated under a new id.
        if (res.status === 404) this.projectId = undefined;
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        failure = new LangSmithUnavailableError(`LangSmith answered ${res.status}: ${detail}`, res.status);
      } catch (error) {
        failure = new LangSmithUnavailableError(
          `LangSmith request failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      const retryable = failure.status === undefined || failure.status === 429 || failure.status >= 500;
      if (!retryable || attempt >= MAX_ATTEMPTS) throw failure;
      await new Promise((r) => setTimeout(r, (this.opts.retryDelayMs ?? 1000) * attempt));
    }
  }
}
