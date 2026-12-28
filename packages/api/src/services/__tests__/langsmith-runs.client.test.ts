import { LangSmithRunsClient, LangSmithUnavailableError } from '../langsmith/langsmith-runs.client';

const DAY = 24 * 60 * 60 * 1000;
const end = new Date('2026-12-22T00:00:00.000Z');
const start = new Date(end.getTime() - 30 * DAY);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const project = () => json({ items: [{ id: 'project-1' }], next_cursor: null });

let fetchMock: jest.SpiedFunction<typeof fetch>;
const make = (opts = {}) =>
  new LangSmithRunsClient({
    apiKey: 'key', apiUrl: 'https://api.smith.langchain.com', projectName: 'my project', retryDelayMs: 0, ...opts,
  });
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
const body = (i: number) => JSON.parse(String(fetchMock.mock.calls[i][1]?.body));

// Per test: the jest config restores mocks between tests. The default never reaches the network.
beforeEach(() => {
  fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected request'));
});
afterEach(() => fetchMock.mockRestore());

describe('LangSmithRunsClient', () => {
  it('queries v2 with the project id and an explicit window, and follows the cursor', async () => {
    fetchMock
      .mockResolvedValueOnce(project())
      .mockResolvedValueOnce(json({ items: [{ id: 'a' }], next_cursor: 'c1' }))
      .mockResolvedValueOnce(json({ items: [{ id: 'b' }], next_cursor: null }));

    const runs = await make().listLlmRuns({ start, end, filter: 'has(tags, "user:1")' });

    expect(runs.map((r) => r.id)).toEqual(['a', 'b']);
    expect(urls()).toEqual([
      'https://api.smith.langchain.com/api/v2/sessions?name=my%20project',
      'https://api.smith.langchain.com/api/v2/runs/query',
      'https://api.smith.langchain.com/api/v2/runs/query',
    ]);
    expect(body(1)).toMatchObject({
      project_ids: ['project-1'],
      run_type: 'LLM',
      min_start_time: start.toISOString(),
      max_start_time: end.toISOString(),
      filter: 'has(tags, "user:1")',
    });
    expect(body(1).selects).toEqual(expect.arrayContaining(['TAGS', 'EXTRA', 'PROMPT_TOKENS', 'START_TIME']));
    expect(body(1).cursor).toBeUndefined();
    expect(body(2).cursor).toBe('c1');
  });

  it('looks the project up once', async () => {
    fetchMock.mockResolvedValueOnce(project()).mockImplementation(async () => json({ items: [] }));
    const client = make();
    await client.listLlmRuns({ start, end });
    await client.listLlmRuns({ start, end });
    expect(urls().filter((u) => u.includes('/sessions'))).toHaveLength(1);
  });

  it('keeps the window within the 401 days the API accepts', async () => {
    fetchMock.mockResolvedValueOnce(project()).mockResolvedValueOnce(json({ items: [] }));
    await make().listLlmRuns({ start: new Date('2020-01-01'), end });
    expect(body(1).min_start_time).toBe(new Date(end.getTime() - 400 * DAY).toISOString());
  });

  it('accepts an endpoint that already carries the API path', async () => {
    fetchMock.mockResolvedValueOnce(project()).mockResolvedValueOnce(json({ items: [] }));
    await make({ apiUrl: 'https://eu.api.smith.langchain.com/api/v1/' }).listLlmRuns({ start, end });
    expect(urls()[1]).toBe('https://eu.api.smith.langchain.com/api/v2/runs/query');
  });

  it('retries 429 and 5xx', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 429))
      .mockResolvedValueOnce(project())
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ items: [{ id: 'a' }] }));
    await expect(make().listLlmRuns({ start, end })).resolves.toHaveLength(1);
  });

  it('does not retry a 410 and reports it as unavailable', async () => {
    fetchMock.mockResolvedValueOnce(project()).mockResolvedValueOnce(json({ detail: 'gone' }, 410));
    await expect(make().listLlmRuns({ start, end })).rejects.toMatchObject({
      name: 'LangSmithUnavailableError', status: 410,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up on network errors after three attempts', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(make().listLlmRuns({ start, end })).rejects.toBeInstanceOf(LangSmithUnavailableError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['a missing project', () => json({ items: [] })],
    ['an unexpected body', () => json({})],
  ])('reports %s as unavailable, not as no runs', async (_name, response) => {
    fetchMock.mockImplementation(async () => response());
    await expect(make().listLlmRuns({ start, end })).rejects.toBeInstanceOf(LangSmithUnavailableError);
  });

  it('needs an API key', async () => {
    await expect(make({ apiKey: undefined }).listLlmRuns({ start, end })).rejects.toThrow(/LANGCHAIN_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
