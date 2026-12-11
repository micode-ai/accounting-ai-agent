jest.mock('../../../lib/prisma', () => ({ prisma: { telegramLink: { update: jest.fn() } } }));
jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { AIChatRouter } from '../ai-chat-router';
import type { AIChatService } from '../../ai-chat/ai-chat.service';

const link = { id: 'l1', userId: 'u1', activeConversationId: 'c1' };

function setup(toolsUsed: string[], chatType = 'private') {
  const svc = { sendMessage: jest.fn().mockResolvedValue({ assistantMessage: { content: 'ok' }, toolsUsed }) };
  const reminderActions = { sendKeyboard: jest.fn().mockResolvedValue(undefined) };
  const ctx = { chat: { type: chatType }, message: { text: 'q' }, sendChatAction: jest.fn(), reply: jest.fn() };
  const router = new AIChatRouter(svc as unknown as AIChatService, reminderActions as never);
  return { ctx, reminderActions, router };
}

test.each(['get_reminders', 'set_reminder_status', 'add_reminder', 'set_reminder_applicable'])(
  'sends the reminder keyboard after the reply when %s was used',
  async (tool) => {
    const { ctx, reminderActions, router } = setup(['get_invoices', tool]);
    await router.route(ctx as never, link);
    expect(ctx.reply).toHaveBeenCalled();
    expect(reminderActions.sendKeyboard).toHaveBeenCalledWith(ctx, 'u1');
  },
);

test('does not send the keyboard when no reminder tool was used', async () => {
  const { ctx, reminderActions, router } = setup(['get_invoices']);
  await router.route(ctx as never, link);
  expect(reminderActions.sendKeyboard).not.toHaveBeenCalled();
});

test.each(['group', 'supergroup', 'channel'])('does not send the keyboard in a %s chat', async (type) => {
  const { ctx, reminderActions, router } = setup(['get_reminders'], type);
  await router.route(ctx as never, link);
  expect(reminderActions.sendKeyboard).not.toHaveBeenCalled();
});
