import { AIChatService } from '../ai-chat.service';
import type { ConversationRepository } from '../conversation-repository';
import type { LangGraphAgentRunner } from '../langgraph-agent-runner';
import type { TTSIntegration } from '../tts-integration';
import { REMINDER_TOOL_NAMES } from '../tools/reminder.tools';

jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

async function run(toolsUsed: string[]) {
  const repo = {
    findAuthorized: jest.fn().mockResolvedValue({ id: 'c1', userId: 'u1', title: 't', messages: [], isShared: false, containsPrivateAiBudgetData: false }),
    getUserDisplayName: jest.fn(),
    appendMessages: jest.fn().mockResolvedValue(undefined),
    updateTitle: jest.fn().mockResolvedValue(undefined),
    markContainsPrivateAiBudgetData: jest.fn(),
  };
  const runner = {
    bindAiBudget: jest.fn().mockResolvedValue(null),
    run: jest.fn().mockResolvedValue({ response: 'r', toolsUsed, actualProvider: 'openai', actualModel: 'gpt-4o', locale: 'en', aiBudgetNonCompanyDataUsed: false }),
  };
  const svc = new AIChatService(
    repo as unknown as ConversationRepository,
    runner as unknown as LangGraphAgentRunner,
    { generateForResponse: jest.fn() } as unknown as TTSIntegration,
  );
  await svc.sendMessage('c1', 'u1', 'hi', 'openai', { ttsEnabled: false });
  const [, msgs] = repo.appendMessages.mock.calls[0];
  return msgs[1].metadata;
}

describe('assistant message reminders flag', () => {
  test.each([...REMINDER_TOOL_NAMES])('is set when %s was used', async (tool) => {
    expect(await run(['get_invoices', tool])).toEqual({ provider: 'openai', model: 'gpt-4o', reminders: true });
  });

  test('is absent when no reminder tool was used', async () => {
    expect(await run(['get_invoices'])).toEqual({ provider: 'openai', model: 'gpt-4o' });
  });
});
