jest.mock('../../../lib/prisma', () => ({ prisma: { telegramLink: { update: jest.fn() } } }));
jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { AIChatRouter } from '../ai-chat-router';
import type { AIChatService } from '../../ai-chat/ai-chat.service';
import { logger } from '../../../utils/logger';
import ru from '../../../i18n/locales/ru.json';

const link = { id: 'l1', userId: 'u1', activeConversationId: 'c1' };
const record = { kind: 'record', recordId: 'r1', period: '2026-11' };
const month = { kind: 'month', period: '2026-11' };

function setup(payslips: unknown[] | undefined, chatType = 'private') {
  const svc = {
    sendMessage: jest.fn().mockResolvedValue({
      assistantMessage: { content: 'ok', metadata: payslips ? { payslips } : {} },
      toolsUsed: ['get_payslip'],
      locale: 'ru',
    }),
  };
  const hr = {
    downloadPayslip: jest.fn().mockResolvedValue({ buffer: Buffer.from('%PDF-a'), fileName: 'pasek-2026-11-r1.pdf' }),
    downloadMonthPayslips: jest.fn().mockResolvedValue({ buffer: Buffer.from('%PDF-b'), fileName: 'paski-2026-11.pdf' }),
  };
  const calls: string[] = [];
  const ctx = {
    chat: { type: chatType },
    message: { text: 'q' },
    sendChatAction: jest.fn(),
    reply: jest.fn(async () => { calls.push('reply'); }),
    replyWithDocument: jest.fn(async () => { calls.push('document'); }),
  };
  const router = new AIChatRouter(svc as unknown as AIChatService, undefined, hr);
  return { ctx, hr, router, calls };
}

beforeEach(() => jest.clearAllMocks());

test('private chat: every attachment is sent as a document after the text, rendered for the linked user', async () => {
  const { ctx, hr, router, calls } = setup([record, month]);
  await router.route(ctx as never, link);
  expect(hr.downloadPayslip).toHaveBeenCalledWith('u1', 'r1');
  expect(hr.downloadMonthPayslips).toHaveBeenCalledWith('u1', '2026-11');
  expect(ctx.replyWithDocument).toHaveBeenNthCalledWith(1, { source: Buffer.from('%PDF-a'), filename: 'pasek-2026-11-r1.pdf' });
  expect(ctx.replyWithDocument).toHaveBeenNthCalledWith(2, { source: Buffer.from('%PDF-b'), filename: 'paski-2026-11.pdf' });
  expect(calls).toEqual(['reply', 'document', 'document']);
});

test.each(['group', 'supergroup', 'channel'])('a %s chat never gets a file', async (type) => {
  const { ctx, hr, router } = setup([record], type);
  await router.route(ctx as never, link);
  expect(ctx.replyWithDocument).not.toHaveBeenCalled();
  expect(hr.downloadPayslip).not.toHaveBeenCalled();
});

test('a render failure: one localized line, the error kind only in the log', async () => {
  const { ctx, hr, router } = setup([record, month]);
  hr.downloadPayslip.mockRejectedValue(new Error('Anna Nowak 5000'));
  await router.route(ctx as never, link);
  expect(ctx.reply).toHaveBeenLastCalledWith(ru.hr.payslipChat.sendFailed);
  expect(ctx.replyWithDocument).toHaveBeenCalledTimes(1);
  expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain('Anna');
});

test('no attachments: nothing extra', async () => {
  const { ctx, hr, router } = setup(undefined);
  await router.route(ctx as never, link);
  expect(ctx.replyWithDocument).not.toHaveBeenCalled();
  expect(hr.downloadPayslip).not.toHaveBeenCalled();
});
