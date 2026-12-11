jest.mock('../../../lib/prisma', () => ({ prisma: { telegramLink: { findUnique: jest.fn() } } }));
jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { prisma } from '../../../lib/prisma';
import { logger } from '../../../utils/logger';
import { ReminderActionsHandler } from '../reminder-actions';
import { ReminderNotFoundError } from '../../reminders/reminders.types';

const findUnique = prisma.telegramLink.findUnique as unknown as jest.Mock;

const item = (o: Record<string, unknown>) => ({
  key: 'k', kind: 'tax', title: 'VAT-7', date: '2026-12-25', daysUntil: 3, urgency: 'soon', status: 'open', canOptOut: true, ...o,
});

function setup(items: unknown[] = [item({ key: 'k1' })]) {
  const store = new Map<string, string>();
  const redis = {
    setEx: jest.fn(async (k: string, _t: number, v: string) => { store.set(k, v); return 'OK'; }),
    get: jest.fn(async (k: string) => store.get(k) ?? null),
  };
  const remindersService = {
    list: jest.fn().mockResolvedValue({ items, hidden: [], hints: [] }),
    setStatus: jest.fn().mockResolvedValue(undefined),
  };
  const handler = new ReminderActionsHandler({ remindersService: remindersService as never, redis: redis as never });
  return { store, redis, remindersService, handler };
}

function sendCtx() {
  return { from: { id: 77, language_code: 'en' }, reply: jest.fn().mockResolvedValue({}) };
}

describe('ReminderActionsHandler.sendKeyboard', () => {
  it('sends one keyboard message with a row per actionable item', async () => {
    const { handler, remindersService, redis } = setup([
      item({ key: 'a', title: 'A', date: '2026-12-25' }),
      item({ key: 'b', title: 'B', kind: 'custom', status: 'suggested' }),
      item({ key: 'c', title: 'Done', status: 'done' }),
      item({ key: 'd', title: 'Paid', status: 'paid' }),
      item({ key: 'e', title: 'Term', kind: 'wfirma_term' }),
    ]);
    const ctx = sendCtx();
    await handler.sendKeyboard(ctx as never, 'u1');
    expect(remindersService.list).toHaveBeenCalledWith('u1', { locale: 'en', includeWfirma: false });
    expect(ctx.reply).toHaveBeenCalledTimes(1);
    const [text, extra] = ctx.reply.mock.calls[0];
    expect(text).toBe('Tap to mark as done:');
    const rows = extra.reply_markup.inline_keyboard;
    expect(rows).toHaveLength(2);
    expect(rows[0][0].text).toBe('✅ A · 25.12');
    expect(rows[0][0].callback_data).toMatch(/^rem:d:[A-Za-z0-9_-]+$/);
    expect(redis.setEx).toHaveBeenCalledTimes(2);
    expect(redis.setEx.mock.calls[0][0]).toMatch(/^telegram:rem:/);
    expect(redis.setEx.mock.calls[0][1]).toBe(7 * 24 * 3600);
    expect(JSON.parse(redis.setEx.mock.calls[0][2])).toEqual({ userId: 'u1', key: 'a', title: 'A', date: '2026-12-25' });
  });

  it('sends nothing when there are no actionable items', async () => {
    const { handler } = setup([item({ status: 'done' })]);
    const ctx = sendCtx();
    await handler.sendKeyboard(ctx as never, 'u1');
    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it('caps at 8 rows, truncates titles and keeps callback_data within 64 bytes', async () => {
    const items = Array.from({ length: 12 }, (_, i) => item({ key: `k${i}`, title: 'x'.repeat(100) }));
    const { handler } = setup(items);
    const ctx = sendCtx();
    await handler.sendKeyboard(ctx as never, 'u1');
    const rows = ctx.reply.mock.calls[0][1].reply_markup.inline_keyboard;
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      expect(Buffer.byteLength(r[0].callback_data)).toBeLessThanOrEqual(64);
      expect(r[0].text.length).toBeLessThanOrEqual(60);
    }
  });

  it('never throws when listing fails', async () => {
    const { handler, remindersService } = setup();
    remindersService.list.mockRejectedValue(new Error('boom'));
    const ctx = sendCtx();
    await expect(handler.sendKeyboard(ctx as never, 'u1')).resolves.toBeUndefined();
    expect(ctx.reply).not.toHaveBeenCalled();
  });
});

describe('ReminderActionsHandler.handleCallback', () => {
  const markup = (token: string, text = '✅ VAT-7 · 25.12') => ({
    inline_keyboard: [[{ text, callback_data: `rem:d:${token}` }], [{ text: '✅ Other · 01.01', callback_data: 'rem:d:zzz' }]],
  });
  function cbCtx(_token: string, reply_markup: unknown) {
    return {
      from: { id: 77, language_code: 'en' },
      answerCbQuery: jest.fn().mockResolvedValue(undefined),
      editMessageReplyMarkup: jest.fn().mockResolvedValue(undefined),
      callbackQuery: { message: { reply_markup } },
    };
  }
  const stored = JSON.stringify({ userId: 'u1', key: 'k1', title: 'VAT-7', date: '2026-12-25' });

  beforeEach(() => {
    findUnique.mockReset();
    findUnique.mockResolvedValue({ userId: 'u1' });
  });

  it('marks done and switches only the tapped row to the undo button', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    const ctx = cbCtx('tok', markup('tok'));
    await handler.handleCallback(ctx as never, 'rem:d:tok');
    expect(findUnique).toHaveBeenCalledWith({ where: { telegramUserId: '77' } });
    expect(remindersService.setStatus).toHaveBeenCalledWith('u1', 'k1', 'done');
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Marked as done ✓');
    const rows = ctx.editMessageReplyMarkup.mock.calls[0][0].inline_keyboard;
    expect(rows[0][0]).toEqual({ text: '↩️ VAT-7 · 25.12', callback_data: 'rem:o:tok' });
    expect(rows[1][0]).toEqual({ text: '✅ Other · 01.01', callback_data: 'rem:d:zzz' });
  });

  it('undo reopens and restores the done button', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    const ctx = cbCtx('tok', markup('tok', '↩️ VAT-7 · 25.12'));
    await handler.handleCallback(ctx as never, 'rem:o:tok');
    expect(remindersService.setStatus).toHaveBeenCalledWith('u1', 'k1', 'open');
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Marked as not done');
    expect(ctx.editMessageReplyMarkup.mock.calls[0][0].inline_keyboard[0][0]).toEqual({ text: '✅ VAT-7 · 25.12', callback_data: 'rem:d:tok' });
  });

  it('answers with an expired toast for an unknown token', async () => {
    const { handler, remindersService } = setup();
    const ctx = cbCtx('nope', markup('nope'));
    await handler.handleCallback(ctx as never, 'rem:d:nope');
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('This button has expired, ask again');
    expect(remindersService.setStatus).not.toHaveBeenCalled();
  });

  it('ignores unknown actions and changes nothing', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    const ctx = cbCtx('tok', markup('tok'));
    await handler.handleCallback(ctx as never, 'rem:x:tok');
    expect(remindersService.setStatus).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('This button has expired, ask again');
  });

  it('keeps buttons without callback_data when rebuilding the keyboard', async () => {
    const { handler, store } = setup();
    store.set('telegram:rem:tok', stored);
    const ctx = cbCtx('tok', { inline_keyboard: [[{ text: 'Link', url: 'https://x.y' }, { text: '✅ VAT-7 · 25.12', callback_data: 'rem:d:tok' }]] });
    await handler.handleCallback(ctx as never, 'rem:d:tok');
    const row = ctx.editMessageReplyMarkup.mock.calls[0][0].inline_keyboard[0];
    expect(row[0]).toEqual({ text: 'Link', url: 'https://x.y' });
    expect(row[1].callback_data).toBe('rem:o:tok');
  });

  it('rejects a Telegram user linked to a different account', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    findUnique.mockResolvedValue({ userId: 'other' });
    const ctx = cbCtx('tok', markup('tok'));
    await handler.handleCallback(ctx as never, 'rem:d:tok');
    expect(remindersService.setStatus).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Not allowed');
    expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
  });

  it('rejects an unlinked Telegram user', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    findUnique.mockResolvedValue(null);
    const ctx = cbCtx('tok', markup('tok'));
    await handler.handleCallback(ctx as never, 'rem:d:tok');
    expect(remindersService.setStatus).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Not allowed');
  });

  it('shows a toast and does not throw when the reminder no longer exists', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    remindersService.setStatus.mockRejectedValue(new ReminderNotFoundError());
    const ctx = cbCtx('tok', markup('tok'));
    await expect(handler.handleCallback(ctx as never, 'rem:d:tok')).resolves.toBeUndefined();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('This reminder no longer exists');
    expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
  });

  it('shows a generic toast and logs only userId and message on other errors', async () => {
    const { handler, store, remindersService } = setup();
    store.set('telegram:rem:tok', stored);
    remindersService.setStatus.mockRejectedValue(new Error('db down'));
    const ctx = cbCtx('tok', markup('tok'));
    await expect(handler.handleCallback(ctx as never, 'rem:d:tok')).resolves.toBeUndefined();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Something went wrong, please try again');
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), { userId: 'u1', error: 'db down' });
  });
});
