import { TaxDeadlineReminderService } from '../tax-deadline-reminder.service';
import { prisma } from '../../../lib/prisma';
import { redis } from '../../../lib/redis';

jest.mock('../../../lib/prisma', () => ({
  prisma: {
    telegramLink: { findMany: jest.fn() },
    user: { findMany: jest.fn() },
  },
}));
jest.mock('../../../lib/redis', () => ({ redis: { get: jest.fn(), setEx: jest.fn() } }));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const REMIND_HOUR = parseInt(process.env.TAX_REMINDER_HOUR ?? '9', 10);
// 2026-03-10 at the reminder hour (local); +5 days = 2026-03-15 (Sunday -> ZUS/other deadlines shift)
const NOW = new Date(2026, 2, 10, REMIND_HOUR, 0, 0);

const makeTelegram = (initialized: boolean) => ({
  isInitialized: jest.fn().mockReturnValue(initialized),
  sendProactiveMessage: jest.fn().mockResolvedValue(undefined),
});
const makePush = (enabled: boolean) => ({
  isEnabled: jest.fn().mockReturnValue(enabled),
  sendToUser: jest.fn().mockResolvedValue({ sent: 1, removed: 0 }),
});

const build = (telegram: any, push: any) => new TaxDeadlineReminderService(telegram, push);

// Find a lead-day count with at least one real deadline so tests exercise matching.
const findLeadWithDeadline = (): { lead: number; service: any } => {
  const service: any = build(makeTelegram(false), makePush(false));
  for (let lead = 1; lead <= 30; lead++) {
    if (service.matchingDeadlines(NOW, lead, 'en').length > 0) return { lead, service };
  }
  throw new Error('no deadline found in test window');
};

describe('TaxDeadlineReminderService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
    (redis.get as jest.Mock).mockResolvedValue(null);
    (redis.setEx as jest.Mock).mockResolvedValue('OK');
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([]);
  });
  afterEach(() => jest.useRealTimers());

  const tick = (svc: any) => svc.tick();

  it('tick sends push reminders when Telegram bot is not initialized', async () => {
    const { lead } = findLeadWithDeadline();
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u1', locale: 'en', pushReminderLeadDays: lead },
    ]);
    const telegram = makeTelegram(false);
    const push = makePush(true);
    await tick(build(telegram, push));
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
    expect(telegram.sendProactiveMessage).not.toHaveBeenCalled();
  });

  it('skips Telegram loop when bot not initialized', async () => {
    await tick(build(makeTelegram(false), makePush(true)));
    expect(prisma.telegramLink.findMany).not.toHaveBeenCalled();
    expect(prisma.user.findMany).toHaveBeenCalled();
  });

  it('push loop only for users with pushRemindersEnabled and >=1 subscription, using pushReminderLeadDays', async () => {
    const { lead } = findLeadWithDeadline();
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u1', locale: 'en', pushReminderLeadDays: lead },
    ]);
    const push = makePush(true);
    await build(makeTelegram(false), push).runDaily(NOW);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { pushRemindersEnabled: true, deletedAt: null, pushSubscriptions: { some: {} } },
      })
    );
  });

  it('sends nothing to push users when no deadline matches their lead days', async () => {
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u2', locale: 'en', pushReminderLeadDays: 3 },
    ]);
    const push = makePush(true);
    const svc: any = build(makeTelegram(false), push);
    jest.spyOn(svc, 'matchingDeadlines').mockReturnValue([]);
    await svc.runDaily(NOW);
    expect(push.sendToUser).not.toHaveBeenCalled();
  });

  it("push payload is {title, body, url:'/chat', tag:'tax-<yyyy-mm-dd>'} in user.locale", async () => {
    const { lead, service } = findLeadWithDeadline();
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u1', locale: 'ru', pushReminderLeadDays: lead },
    ]);
    const push = makePush(true);
    await build(makeTelegram(false), push).runDaily(NOW);

    const target = new Date(NOW);
    target.setHours(0, 0, 0, 0);
    target.setDate(target.getDate() + lead);
    const y = target.getFullYear();
    const m = String(target.getMonth() + 1).padStart(2, '0');
    const d = String(target.getDate()).padStart(2, '0');

    const [userId, payload] = push.sendToUser.mock.calls[0];
    expect(userId).toBe('u1');
    expect(payload.url).toBe('/chat');
    expect(payload.tag).toBe(`tax-${y}-${m}-${d}`);
    expect(payload.title).toMatch(/^Налоговые сроки (завтра|через \d+ (день|дня|дней))$/);
    const names = service.matchingDeadlines(NOW, lead, 'ru').map((x: any) => x.name);
    const lines = payload.body.split('\n');
    expect(lines).toHaveLength(names.length);
    names.forEach((n: string, i: number) => expect(lines[i]).toContain(`${n} — `));
  });

  it('continues the push loop when one user fails', async () => {
    const { lead } = findLeadWithDeadline();
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'bad', locale: 'en', pushReminderLeadDays: lead },
      { id: 'good', locale: 'en', pushReminderLeadDays: lead },
    ]);
    const push = makePush(true);
    push.sendToUser.mockRejectedValueOnce(new Error('boom'));
    await build(makeTelegram(false), push).runDaily(NOW);
    expect(push.sendToUser).toHaveBeenCalledTimes(2);
  });

  it('skips both loops when neither channel is available', async () => {
    await tick(build(makeTelegram(false), makePush(false)));
    expect(redis.get).not.toHaveBeenCalled();
    expect(prisma.telegramLink.findMany).not.toHaveBeenCalled();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('one Redis day key dedups both channels', async () => {
    const svc = build(makeTelegram(true), makePush(true));
    await tick(svc);
    expect(redis.setEx).toHaveBeenCalledTimes(1);
    expect(prisma.telegramLink.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);

    (redis.get as jest.Mock).mockResolvedValue('1');
    await tick(svc);
    expect(redis.setEx).toHaveBeenCalledTimes(1);
    expect(prisma.telegramLink.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
  });

  it('formats the ru push title with proper plurals', () => {
    const svc: any = build(makeTelegram(false), makePush(false));
    expect(svc.formatPushTitle(1, 'ru')).toBe('Налоговые сроки завтра');
    expect(svc.formatPushTitle(3, 'ru')).toBe('Налоговые сроки через 3 дня');
    expect(svc.formatPushTitle(7, 'ru')).toBe('Налоговые сроки через 7 дней');
    expect(svc.formatPushTitle(11, 'ru')).toBe('Налоговые сроки через 11 дней');
    expect(svc.formatPushTitle(21, 'ru')).toBe('Налоговые сроки через 21 день');
  });

  it('still sends push when the Telegram loop fails', async () => {
    const { lead } = findLeadWithDeadline();
    (prisma.telegramLink.findMany as jest.Mock).mockRejectedValue(new Error('db down'));
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u1', locale: 'en', pushReminderLeadDays: lead },
    ]);
    const push = makePush(true);
    await build(makeTelegram(true), push).runDaily(NOW);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
  });

  it('sends Telegram reminder for a linked user', async () => {
    const { lead } = findLeadWithDeadline();
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([
      { id: 'l1', userId: 'u1', telegramUserId: 'tg-42', reminderEnabled: true, reminderLeadDays: lead, user: { locale: 'en' } },
    ]);
    const telegram = makeTelegram(true);
    await build(telegram, makePush(false)).runDaily(NOW);
    expect(telegram.sendProactiveMessage).toHaveBeenCalledTimes(1);
    expect(telegram.sendProactiveMessage.mock.calls[0][0]).toBe('tg-42');
  });
});
