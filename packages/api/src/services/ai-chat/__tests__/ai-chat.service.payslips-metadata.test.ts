import { AIChatService } from '../ai-chat.service';
import type { ConversationRepository } from '../conversation-repository';
import type { LangGraphAgentRunner } from '../langgraph-agent-runner';
import type { TTSIntegration } from '../tts-integration';

jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

async function run(payslips: unknown[], options: { aiBudgetCompanyOnly?: boolean } = {}) {
  const repo = {
    findAuthorized: jest.fn().mockResolvedValue({ id: 'c1', userId: 'u1', title: 't', messages: [], isShared: false, containsPrivateAiBudgetData: false }),
    getUserDisplayName: jest.fn(),
    appendMessages: jest.fn().mockResolvedValue(undefined),
    updateTitle: jest.fn().mockResolvedValue(undefined),
    markContainsPrivateAiBudgetData: jest.fn(),
  };
  const runner = {
    bindAiBudget: jest.fn().mockResolvedValue(null),
    run: jest.fn().mockResolvedValue({ response: 'r', toolsUsed: [], actualProvider: 'openai', actualModel: 'gpt-4o', locale: 'en', aiBudgetNonCompanyDataUsed: false, payslips }),
  };
  const svc = new AIChatService(
    repo as unknown as ConversationRepository,
    runner as unknown as LangGraphAgentRunner,
    { generateForResponse: jest.fn() } as unknown as TTSIntegration,
  );
  const result = await svc.sendMessage('c1', 'u1', 'hi', 'openai', { ttsEnabled: false, ...options });
  const [, msgs] = repo.appendMessages.mock.calls[0];
  return { metadata: msgs[1].metadata, runOptions: runner.run.mock.calls[0][5], result };
}

describe('assistant message payslip attachments', () => {
  test('are stored in metadata when the tool attached some', async () => {
    const a = [{ kind: 'record', recordId: 'r1', period: '2026-11' }];
    const { metadata, result } = await run(a);
    expect(metadata).toEqual({ provider: 'openai', model: 'gpt-4o', payslips: a });
    expect(result.assistantMessage.metadata?.payslips).toEqual(a);
  });

  test('are absent when there are none', async () => {
    expect((await run([])).metadata).toEqual({ provider: 'openai', model: 'gpt-4o' });
  });

  test('a private audience by default', async () => {
    expect((await run([])).runOptions).toMatchObject({ audiencePrivate: true });
  });

  test('a Telegram group (company-only audience) is not private', async () => {
    expect((await run([], { aiBudgetCompanyOnly: true })).runOptions).toMatchObject({ audiencePrivate: false });
  });
});
