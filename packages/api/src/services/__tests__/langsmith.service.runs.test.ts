import { PrismaClient } from '@prisma/client';
import { LangSmithService } from '../langsmith/langsmith.service';
import { LangSmithUnavailableError } from '../langsmith/langsmith-runs.client';

const prisma = {
  user: {
    findUnique: jest.fn().mockResolvedValue({ ttsCostUsd: 0.5, ttsCharactersUsed: 10 }),
    findMany: jest.fn().mockResolvedValue([{ id: 'u1', ttsCostUsd: 0.5, ttsCharactersUsed: 10 }]),
    aggregate: jest.fn().mockResolvedValue({ _sum: { ttsCostUsd: 0.5, ttsCharactersUsed: 10 } }),
  },
  aIConversation: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
} as unknown as PrismaClient;

const run = {
  id: 'r1', name: 'ChatOpenAI', run_type: 'LLM',
  start_time: '2026-12-20T10:00:00.000Z', end_time: '2026-12-20T10:00:02.000Z',
  prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500,
  tags: ['user:u1', 'conv:c1'], extra: { metadata: { model: 'gpt-4o' } },
};

function make(listLlmRuns: jest.Mock) {
  const service = new LangSmithService(prisma);
  (service as any).client = { listLlmRuns };
  return service;
}
const down = () => jest.fn().mockRejectedValue(new LangSmithUnavailableError('410', 410));

describe('LangSmithService reads', () => {
  it('maps a v2 run to user costs', async () => {
    const list = jest.fn().mockResolvedValue([run]);
    const data = await make(list).getDashboardData({ userId: 'u1', timeRange: 'month' });

    expect(list.mock.calls[0][0].filter).toBe('has(tags, "user:u1")');
    expect(data.userSummary).toMatchObject({
      runCount: 1, conversationCount: 1, promptTokens: 1000, completionTokens: 500, totalTokens: 1500, avgLatencyMs: 2000,
    });
    expect(data.userSummary.totalCost).toBeGreaterThan(0);
    expect(data.byModel[0]).toMatchObject({ model: 'gpt-4o', provider: 'openai' });
  });

  it('reads a conversation over the whole retention, not the last day', async () => {
    const list = jest.fn().mockResolvedValue([run]);
    const [detail] = await make(list).getConversationRuns('c1');
    const { start, end, filter } = list.mock.calls[0][0];
    expect(end.getTime() - start.getTime()).toBe(400 * 24 * 60 * 60 * 1000);
    expect(filter).toBe('has(tags, "conv:c1")');
    expect(detail).toMatchObject({ runId: 'r1', runType: 'llm' });
  });

  it('fails, and caches nothing, when LangSmith cannot be read', async () => {
    const list = down();
    const service = make(list);
    const params = { userId: 'u1', timeRange: 'month' as const };
    await expect(service.getUserSummary(params)).rejects.toBeInstanceOf(LangSmithUnavailableError);
    list.mockResolvedValueOnce([run]);
    await expect(service.getUserSummary(params)).resolves.toMatchObject({ runCount: 1 });
  });

  it('admin figures: LLM unknown, TTS still from the database', async () => {
    expect(await make(down()).getAdminTotals()).toEqual({
      totalCost: null, totalTokens: null, totalConversations: null, totalRuns: null,
      ttsCost: 0.5, ttsCharacters: 10, ttsCalls: 0,
    });
    const { stats, llmAvailable } = await make(down()).getAllUserStats();
    expect(llmAvailable).toBe(false);
    expect(stats.get('u1')?.ttsCost).toBe(0.5);
  });
});
