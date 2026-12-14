import { TaxDeadlineReminderService } from '../tax-deadline-reminder.service';
import { prisma } from '../../../lib/prisma';
import { redis } from '../../../lib/redis';
import { logger } from '../../../utils/logger';
import { RemindersService } from '../../reminders/reminders.service';
import { TaxCalendarService } from '../../tax-calendar.service';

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

const item = (title: string, date: string, extra: Record<string, unknown> = {}) => ({
  key: `k-${title}`,
  kind: 'tax',
  title,
  date,
  daysUntil: 1,
  urgency: 'urgent',
  status: 'open',
  canOptOut: true,
  ...extra,
});
const makeReminders = (items: any[] = [item('VAT-7', '2026-03-15', { description: 'VAT return' })]) => ({
  dueForNotification: jest.fn().mockResolvedValue(items),
});

const build = (telegram: any, push: any, reminders: any = makeReminders(), sync?: any) =>
  new TaxDeadlineReminderService(telegram, push, reminders, sync);

const LEAD = 5;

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
    const lead = LEAD;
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
    const lead = LEAD;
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
    await build(makeTelegram(false), push, makeReminders([])).runDaily(NOW);
    expect(push.sendToUser).not.toHaveBeenCalled();
  });

  it("push payload is {title, body, url:'/chat', tag:'tax-<yyyy-mm-dd>'} in user.locale", async () => {
    const lead = LEAD;
    const reminders = makeReminders([item('A', '2026-03-15'), item('B', '2026-03-15')]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u1', locale: 'ru', pushReminderLeadDays: lead },
    ]);
    const push = makePush(true);
    await build(makeTelegram(false), push, reminders).runDaily(NOW);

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
    const names = ['A', 'B'];
    const lines = payload.body.split('\n');
    expect(lines).toHaveLength(names.length);
    names.forEach((n: string, i: number) => expect(lines[i]).toContain(`${n} — `));
  });

  it('continues the push loop when one user fails', async () => {
    const lead = LEAD;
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
    const lead = LEAD;
    (prisma.telegramLink.findMany as jest.Mock).mockRejectedValue(new Error('db down'));
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'u1', locale: 'en', pushReminderLeadDays: lead },
    ]);
    const push = makePush(true);
    await build(makeTelegram(true), push).runDaily(NOW);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
  });

  it('sends Telegram reminder for a linked user', async () => {
    const lead = LEAD;
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([
      { id: 'l1', userId: 'u1', telegramUserId: 'tg-42', reminderEnabled: true, reminderLeadDays: lead, user: { locale: 'en' } },
    ]);
    const telegram = makeTelegram(true);
    await build(telegram, makePush(false)).runDaily(NOW);
    expect(telegram.sendProactiveMessage).toHaveBeenCalledTimes(1);
    expect(telegram.sendProactiveMessage.mock.calls[0][0]).toBe('tg-42');
  });

  it('sends exactly what dueForNotification returns, per user, on both channels', async () => {
    const reminders = makeReminders([
      item('Custom call', '2026-03-15', { kind: 'custom' }),
      item('VAT-7', '2026-03-15', { description: 'VAT return' }),
    ]);
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([
      { id: 'l1', userId: 'tg-user', telegramUserId: 'tg-1', reminderEnabled: true, reminderLeadDays: 5, user: { locale: 'pl' } },
    ]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([{ id: 'push-user', locale: 'en', pushReminderLeadDays: 3 }]);
    const telegram = makeTelegram(true);
    const push = makePush(true);
    await build(telegram, push, reminders).runDaily(NOW);

    const [tgUser, tgDate, tgLocale] = reminders.dueForNotification.mock.calls[0];
    expect([tgUser, tgLocale]).toEqual(['tg-user', 'pl']);
    expect(tgDate).toEqual(new Date(2026, 2, 15));
    const [pUser, pDate, pLocale] = reminders.dueForNotification.mock.calls[1];
    expect([pUser, pLocale]).toEqual(['push-user', 'en']);
    expect(pDate).toEqual(new Date(2026, 2, 13));

    const msg = telegram.sendProactiveMessage.mock.calls[0][1] as string;
    expect(msg).toContain('• Custom call');
    expect(msg).not.toContain('Custom call —');
    expect(msg).toContain('• VAT-7 — VAT return');
    const body = (push.sendToUser.mock.calls[0][1] as any).body.split('\n');
    expect(body).toHaveLength(2);
    expect(body[0]).toMatch(/^Custom call — /);
    expect(body[1]).toMatch(/^VAT-7 — /);
    expect((push.sendToUser.mock.calls[0][1] as any).tag).toBe('tax-2026-03-13');
  });

  it('sends nothing when dueForNotification returns an empty list (done / opted-out items)', async () => {
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([
      { id: 'l1', userId: 'u1', telegramUserId: 'tg-1', reminderEnabled: true, reminderLeadDays: 5, user: { locale: 'en' } },
    ]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([{ id: 'u1', locale: 'en', pushReminderLeadDays: 5 }]);
    const telegram = makeTelegram(true);
    const push = makePush(true);
    await build(telegram, push, makeReminders([])).runDaily(NOW);
    expect(telegram.sendProactiveMessage).not.toHaveBeenCalled();
    expect(push.sendToUser).not.toHaveBeenCalled();
  });

  it('logs and continues when dueForNotification throws for one user', async () => {
    const reminders = makeReminders();
    reminders.dueForNotification.mockRejectedValueOnce(new Error('db boom'));
    (prisma.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'bad', locale: 'en', pushReminderLeadDays: 5 },
      { id: 'good', locale: 'en', pushReminderLeadDays: 5 },
    ]);
    const push = makePush(true);
    await build(makeTelegram(false), push, reminders).runDaily(NOW);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
    expect(push.sendToUser.mock.calls[0][0]).toBe('good');
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ userId: 'bad', error: 'db boom' })
    );
  });

  it('runs the payment sync once and keeps sending when it throws', async () => {
    const sync = { runForAllConnected: jest.fn().mockRejectedValue(new Error('sync down')) };
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([
      { id: 'l1', userId: 'u1', telegramUserId: 'tg-1', reminderEnabled: true, reminderLeadDays: 5, user: { locale: 'en' } },
    ]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([{ id: 'u1', locale: 'en', pushReminderLeadDays: 5 }]);
    const telegram = makeTelegram(true);
    const push = makePush(true);
    await build(telegram, push, makeReminders(), sync).runDaily(NOW);
    expect(sync.runForAllConnected).toHaveBeenCalledTimes(1);
    expect(sync.runForAllConnected).toHaveBeenCalledWith(NOW);
    expect(telegram.sendProactiveMessage).toHaveBeenCalledTimes(1);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
  });

  describe('with a real RemindersService', () => {
    const U = '11111111-1111-1111-1111-111111111111';
    const makeReal = (statusRows: any[] = [], optOuts: any[] = [], customs: any[] = []) => {
      const p: any = {
        user: { findUnique: jest.fn().mockResolvedValue({ organizationId: null, orgMembershipStatus: 'active' }) },
        reminderStatus: { findMany: jest.fn().mockResolvedValue(statusRows) },
        reminderRuleOptOut: { findMany: jest.fn().mockResolvedValue(optOuts) },
        reminderHint: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
        customReminder: { findMany: jest.fn().mockResolvedValue(customs) },
      };
      return new RemindersService({
        prisma: p,
        taxCalendar: new TaxCalendarService(),
        wfirmaFactory: { hasUserCredentials: jest.fn().mockResolvedValue(false) } as any,
        now: () => NOW,
      });
    };
    // First lead-day window (from NOW) that has a tax deadline.
    const findLead = async (): Promise<{ lead: number; open: any[] }> => {
      for (let lead = 1; lead <= 40; lead++) {
        const target = new Date(NOW);
        target.setHours(0, 0, 0, 0);
        target.setDate(target.getDate() + lead);
        const open = await makeReal().dueForNotification(U, target, 'en');
        if (open.length > 0) return { lead, open };
      }
      throw new Error('no deadline found in test window');
    };
    const runPush = async (real: RemindersService, lead: number) => {
      (prisma.user.findMany as jest.Mock).mockResolvedValue([{ id: U, locale: 'en', pushReminderLeadDays: lead }]);
      const push = makePush(true);
      await build(makeTelegram(false), push, real).runDaily(NOW);
      return push;
    };

    it('sends a due tax item, and a done row suppresses it', async () => {
      const { lead, open } = await findLead();

      expect((await runPush(makeReal(), lead)).sendToUser).toHaveBeenCalledTimes(1);

      const doneRows = open.map((i) => ({ itemKey: i.key, status: 'done', source: 'manual', evidence: null }));
      expect((await runPush(makeReal(doneRows), lead)).sendToUser).not.toHaveBeenCalled();
    });

    it('does not send an opted-out group', async () => {
      const { lead, open } = await findLead();
      const groups = [...new Set(open.map((i) => i.ruleGroup).filter(Boolean))].map((g) => ({ ruleGroup: g }));
      expect(groups.length).toBeGreaterThan(0);
      expect((await runPush(makeReal([], groups), lead)).sendToUser).not.toHaveBeenCalled();
    });

    it('sends a custom reminder', async () => {
      const real = makeReal([], [], [
        { id: 'c1', userId: U, title: 'Call accountant', note: null, date: new Date('2026-03-15T00:00:00Z'), repeat: 'none' },
      ]);
      const push = await runPush(real, LEAD);
      expect(push.sendToUser).toHaveBeenCalledTimes(1);
      expect((push.sendToUser.mock.calls[0][1] as any).body).toContain('Call accountant');
    });
  });
});

describe('TaxDeadlineReminderService with HR checks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.telegramLink.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([]);
  });

  it('runDaily calls the hr notifier and survives its error', async () => {
    const hr = { runDaily: jest.fn().mockRejectedValue(new Error('boom')) };
    const push = makePush(true);
    const svc = new TaxDeadlineReminderService(makeTelegram(false) as any, push as any, makeReminders() as any, undefined, hr);
    await svc.runDaily(NOW);
    expect(hr.runDaily).toHaveBeenCalledWith(NOW);
    expect(prisma.user.findMany).toHaveBeenCalled();
  });
});
