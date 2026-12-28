import { HrChecksNotifier } from '../hr-checks-notifier';
import { buildHrAccess } from '../../hr-access';
import type { HrCheckItem } from '../types';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const NOW = new Date(2026, 11, 11, 9);
const item = (key: string, p: Partial<HrCheckItem> = {}): HrCheckItem => ({
  key, type: 'unpaid', severity: 'urgent', employeeId: 'e1', employeeName: 'Anna Testowa', contractId: 'c1',
  period: '2026-11', importId: null, payrollRecordId: 'p1', list: '1/11/2026', ...p,
});
type U = { id: string; locale: string; pushRemindersEnabled: boolean; telegramLink: { telegramUserId: string; reminderEnabled: boolean } | null; _count: { pushSubscriptions: number } };
const user = (id: string, o: Partial<U> = {}): U => ({ id, locale: 'en', pushRemindersEnabled: false, telegramLink: null, _count: { pushSubscriptions: 0 }, ...o });

function setup(opts: { admins?: U[]; personal?: U[]; items?: HrCheckItem[]; member?: string[] } = {}) {
  const admins = opts.admins ?? [];
  const personal = opts.personal ?? [];
  const prisma = {
    user: { findMany: jest.fn().mockImplementation(({ where }) => Promise.resolve(where.orgRole ? admins : personal.filter((u) => where.id.in.includes(u.id)))) },
    employee: { findMany: jest.fn().mockResolvedValue(personal.map((u) => ({ userId: u.id }))) },
  };
  const checks = {
    pendingNotifications: jest.fn().mockResolvedValue(opts.items ?? [item('unpaid:p1'), item('unpaid:p2', { employeeName: 'Jan Probny' })]),
    markNotified: jest.fn().mockResolvedValue(undefined),
  };
  const telegram = { isInitialized: jest.fn().mockReturnValue(true), sendProactiveMessage: jest.fn().mockResolvedValue(undefined) };
  const push = { isEnabled: jest.fn().mockReturnValue(true), sendToUser: jest.fn().mockResolvedValue({ sent: 1, removed: 0 }) };
  const resolveAccess = jest.fn((userId: string) => Promise.resolve(
    personal.some((u) => u.id === userId)
      ? buildHrAccess(userId, { type: 'user', id: userId, isOrgAdmin: false })
      : buildHrAccess(userId, { type: 'organization', id: 'o1', isOrgAdmin: !(opts.member ?? []).includes(userId) }),
  ));
  const n = new HrChecksNotifier({ prisma: prisma as never, checks, telegram, push, resolveAccess });
  return { n, prisma, checks, telegram, push };
}

describe('HrChecksNotifier', () => {
  const savedUrl = process.env.FRONTEND_URL;
  beforeEach(() => { process.env.FRONTEND_URL = 'https://app.example.test'; });
  afterAll(() => { if (savedUrl === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = savedUrl; });

  it('sends once per admin and marks notified', async () => {
    const { n, checks, telegram, push } = setup({ admins: [
      user('a1', { telegramLink: { telegramUserId: 't1', reminderEnabled: true } }),
      user('a2', { pushRemindersEnabled: true, _count: { pushSubscriptions: 1 } }),
    ] });
    await n.runDaily(NOW);
    expect(checks.pendingNotifications).toHaveBeenCalledTimes(1);
    expect(telegram.sendProactiveMessage).toHaveBeenCalledTimes(1);
    expect(telegram.sendProactiveMessage.mock.calls[0][0]).toBe('t1');
    expect(telegram.sendProactiveMessage.mock.calls[0][1]).toContain('hr?tab=checks');
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
    expect(push.sendToUser.mock.calls[0]).toEqual(['a2', expect.objectContaining({ url: '/hr?tab=checks', tag: 'hr-checks-2026-12-11' })]);
    expect(checks.markNotified).toHaveBeenCalledTimes(1);
    expect(checks.markNotified.mock.calls[0][1]).toEqual(['unpaid:p1', 'unpaid:p2']);
  });

  it('admin candidates are queried as active org admins', async () => {
    const { n, prisma } = setup();
    await n.runDaily(NOW);
    expect(prisma.user.findMany.mock.calls[0][0].where).toMatchObject({ orgRole: 'admin', orgMembershipStatus: 'active', deletedAt: null });
  });

  it('member is never notified', async () => {
    const { n, checks, telegram } = setup({ admins: [user('m1', { telegramLink: { telegramUserId: 't9', reminderEnabled: true } })], member: ['m1'] });
    await n.runDaily(NOW);
    expect(checks.pendingNotifications).not.toHaveBeenCalled();
    expect(telegram.sendProactiveMessage).not.toHaveBeenCalled();
  });

  it('jdg owner is notified in the personal scope', async () => {
    const { n, checks, telegram } = setup({ personal: [user('j1', { telegramLink: { telegramUserId: 't2', reminderEnabled: true } })] });
    await n.runDaily(NOW);
    expect(checks.pendingNotifications.mock.calls[0][0]).toMatchObject({ userId: 'j1', organizationId: null });
    expect(telegram.sendProactiveMessage).toHaveBeenCalledTimes(1);
  });

  it('reminders off means no message', async () => {
    const { n, telegram, push, checks } = setup({ admins: [user('a1', { telegramLink: { telegramUserId: 't1', reminderEnabled: false }, pushRemindersEnabled: false, _count: { pushSubscriptions: 2 } })] });
    await n.runDaily(NOW);
    expect(telegram.sendProactiveMessage).not.toHaveBeenCalled();
    expect(push.sendToUser).not.toHaveBeenCalled();
    expect(checks.markNotified).not.toHaveBeenCalled();
  });

  it('no channel leaves item unnotified', async () => {
    const { n, checks } = setup({ admins: [user('a1')] });
    await n.runDaily(NOW);
    expect(checks.markNotified).not.toHaveBeenCalled();
  });

  it('a failed send is not a send', async () => {
    const { n, checks, telegram } = setup({ admins: [user('a1', { telegramLink: { telegramUserId: 't1', reminderEnabled: true } })] });
    telegram.sendProactiveMessage.mockRejectedValue(new Error('blocked'));
    await n.runDaily(NOW);
    expect(checks.markNotified).not.toHaveBeenCalled();
  });

  it('no pending items sends nothing', async () => {
    const { n, telegram, push } = setup({ items: [], admins: [user('a1', { telegramLink: { telegramUserId: 't1', reminderEnabled: true } })] });
    await n.runDaily(NOW);
    expect(telegram.sendProactiveMessage).not.toHaveBeenCalled();
    expect(push.sendToUser).not.toHaveBeenCalled();
  });

  it('payload has no amounts', async () => {
    const { n, telegram } = setup({ admins: [user('a1', { telegramLink: { telegramUserId: 't1', reminderEnabled: true } })] });
    await n.runDaily(NOW);
    const text: string = telegram.sendProactiveMessage.mock.calls[0][1];
    expect(text).toContain('Anna T.');
    expect(text).not.toContain('Testowa');
    expect(text.replace(/2026-11/g, '').replace(/https?:\/\/\S+/g, '')).not.toMatch(/\d{3,}/);
  });

  it('a long list fits telegram and push limits', async () => {
    const many = Array.from({ length: 80 }, (_, k) => item(`unpaid:p${k}`, { employeeName: 'Анна Тестова' }));
    const { n, telegram, push } = setup({ items: many, admins: [user('a1', { locale: 'ru', telegramLink: { telegramUserId: 't1', reminderEnabled: true }, pushRemindersEnabled: true, _count: { pushSubscriptions: 1 } })] });
    await n.runDaily(NOW);
    expect(telegram.sendProactiveMessage.mock.calls[0][1].length).toBeLessThan(4096);
    const payload = push.sendToUser.mock.calls[0][1];
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThan(3000);
  });

  it('without FRONTEND_URL the telegram text names the place instead of a relative link', async () => {
    const prev = process.env.FRONTEND_URL;
    delete process.env.FRONTEND_URL;
    try {
      const { n, telegram } = setup({ admins: [user('a1', { telegramLink: { telegramUserId: 't1', reminderEnabled: true } })] });
      await n.runDaily(NOW);
      const text: string = telegram.sendProactiveMessage.mock.calls[0][1];
      expect(text).not.toMatch(/(^|\s)\/hr\?tab=checks/);
      expect(text).toContain('HR → Checks');
    } finally {
      if (prev !== undefined) process.env.FRONTEND_URL = prev;
    }
  });
});
