import { AIChatService } from '../ai-chat.service';
import type { TTSIntegration } from '../tts-integration';
import type { ConversationRepository } from '../conversation-repository';
import type { LangGraphAgentRunner } from '../langgraph-agent-runner';
import type { ChatMessage } from '../../../types/ai-chat.types';

jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: Math.random().toString(36), role: 'user', content: 'x', timestamp: new Date(), ...over,
});

function setup(existing: ChatMessage[]) {
  const repo = {
    findAuthorized: jest.fn().mockResolvedValue({
      id: 'c1', userId: 'u1', title: 'Chat 10.12.2026', messages: existing, isShared: false, containsPrivateAiBudgetData: false,
    }),
    getUserDisplayName: jest.fn(),
    appendMessages: jest.fn().mockResolvedValue(undefined),
    updateTitle: jest.fn().mockResolvedValue(undefined),
    markContainsPrivateAiBudgetData: jest.fn(),
  };
  const runner = {
    bindAiBudget: jest.fn().mockResolvedValue(null),
    run: jest.fn().mockResolvedValue({
      response: 'answer', toolsUsed: [], actualProvider: 'openai', actualModel: 'gpt-4o', locale: 'en',
      aiBudgetNonCompanyDataUsed: false,
    }),
  };
  const svc = new AIChatService(
    repo as unknown as ConversationRepository,
    runner as unknown as LangGraphAgentRunner,
    { generateForResponse: jest.fn() } as unknown as TTSIntegration,
  );
  return { repo, svc };
}

describe('AIChatService.sendMessage persistence', () => {
  test('appends only the new user + assistant messages (never rewrites the snapshot)', async () => {
    const card = msg({ role: 'assistant', content: 'card', metadata: { receipt: { ocrId: 'o', ownerId: 'u1', status: 'pending' } } });
    const { repo, svc } = setup([msg({ content: 'hi' }), card]);

    const result = await svc.sendMessage('c1', 'u1', 'second question', 'openai', { ttsEnabled: false });

    expect(repo.appendMessages).toHaveBeenCalledTimes(1);
    const [convId, appended] = repo.appendMessages.mock.calls[0];
    expect(convId).toBe('c1');
    expect(appended).toEqual([result.userMessage, result.assistantMessage]);
    expect(appended).toHaveLength(2);
    expect(appended.map((m: ChatMessage) => m.role)).toEqual(['user', 'assistant']);
    expect(repo).not.toHaveProperty('updateMessages');
  });

  test('sets the title from the first typed user message', async () => {
    const { repo, svc } = setup([]);
    await svc.sendMessage('c1', 'u1', 'How much VAT do I owe?', 'openai', { ttsEnabled: false });
    expect(repo.updateTitle).toHaveBeenCalledWith('c1', 'How much VAT do I owe?');
  });

  test('does not touch the title on later messages', async () => {
    const { repo, svc } = setup([msg({ content: 'first' }), msg({ role: 'assistant', content: 'a' })]);
    await svc.sendMessage('c1', 'u1', 'second', 'openai', { ttsEnabled: false });
    expect(repo.updateTitle).not.toHaveBeenCalled();
  });

  test.each([
    ['metadata.receiptUpload', msg({ content: '📷 Receipt photo', metadata: { receiptUpload: true } })],
    ['legacy receipt-photo label (pl)', msg({ content: '📷 Zdjęcie paragonu' })],
    ['legacy receipt-photo label (ru)', msg({ content: '📷 Фото чека' })],
  ])('a receipt upload (%s) does not count as the first user message', async (_name, upload) => {
    const card = msg({ role: 'assistant', content: 'card', metadata: { receipt: { ocrId: 'o', ownerId: 'u1', status: 'added' } } });
    const { repo, svc } = setup([upload, card]);
    await svc.sendMessage('c1', 'u1', 'Was it booked?', 'openai', { ttsEnabled: false });
    expect(repo.updateTitle).toHaveBeenCalledWith('c1', 'Was it booked?');
  });
});
