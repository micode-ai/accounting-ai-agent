import { ReminderPaymentSync } from '../reminder-payment-sync';
import { TaxCalendarService } from '../../tax-calendar.service';

const NOW = new Date(2026, 10, 10, 12, 0, 0); // 2026-11-10 local
const taxCalendar = new TaxCalendarService();

// Pick a real VAT-7 deadline near NOW (monthly, period = previous month of rule month).
function findVat7() {
  for (const [y, m] of [[2026, 10], [2026, 11], [2026, 9]]) {
    const d = taxCalendar.getDeadlines({ year: y, month: m }, 'en').find((x) => x.ruleKey === 'vat-7');
    if (d && Math.abs(d.date.getTime() - NOW.getTime()) < 40 * 86_400_000) return d;
  }
  throw new Error('no vat-7 deadline');
}
const dl = findVat7();
const pad = (n: number) => String(n).padStart(2, '0');
const dlStr = `${dl.date.getFullYear()}-${pad(dl.date.getMonth() + 1)}-${pad(dl.date.getDate())}`;
const period = dl.ruleMonth === 1 ? { y: dl.date.getFullYear() - 1, m: 12 } : { y: Number(dl.id.split('-').slice(-3)[0]), m: dl.ruleMonth - 1 };
const okr = `/OKR/${String(period.y).slice(2)}M${pad(period.m)}`;

const expense = (externalId: string, accountId = 'acc1', over: any = {}) => ({
  accountId,
  externalId,
  amount: '1234.00',
  currency: 'PLN',
  date: dlStr,
  merchant: 'Urząd Skarbowy',
  description: `VAT-7 ${okr}`,
  ...over,
});

function build(opts: { rows?: any[]; expenses?: Record<string, any[]>; orgMembers?: string[]; scope?: any } = {}) {
  const rows: any[] = opts.rows ?? [];
  const prisma: any = {
    user: { findMany: jest.fn(async () => (opts.orgMembers ?? []).map((id) => ({ id }))) },
    reminderStatus: {
      findMany: jest.fn(async () => rows),
      create: jest.fn(async ({ data }: any) => { rows.push(data); return data; }),
      update: jest.fn(async ({ data }: any) => data),
    },
    reminderRuleOptOut: { findMany: jest.fn(async () => []) },
  };
  const reminders = { resolveScope: jest.fn(async (u: string) => opts.scope ?? { type: 'user', id: u }) };
  const accounts = { getCompanyAccount: jest.fn(async (u: string) => ({ id: `acc-${u}` })) };
  const repo = {
    listMirrorExpenses: jest.fn(async (accountId: string) => (opts.expenses ?? {})[accountId] ?? []),
    listActiveConnections: jest.fn(async () => [{ userId: 'u1' }, { userId: 'u2' }]),
  };
  const sync = new ReminderPaymentSync({ prisma, taxCalendar, reminders, accounts, repo, now: () => NOW } as any);
  return { sync, prisma, reminders, accounts, repo, rows };
}

test('writes a paid row with evidence', async () => {
  const { sync, prisma } = build({ expenses: { 'acc-u1': [expense('e1', 'acc-u1')] } });
  const res = await sync.runForUser('u1', NOW);
  expect(res.paid).toBe(1);
  const data = prisma.reminderStatus.create.mock.calls[0][0].data;
  expect(data).toMatchObject({ scopeType: 'user', scopeId: 'u1', itemKey: dl.id, status: 'paid', source: 'ai_budget', setByUserId: null });
  expect(data.evidence).toMatchObject({ accountId: 'acc-u1', externalId: 'e1', amount: '1234.00', currency: 'PLN', date: dlStr });
});

test('does not touch a manually done item', async () => {
  const { sync, prisma } = build({
    rows: [{ itemKey: dl.id, status: 'done', source: 'manual', dismissedExpenseIds: [] }],
    expenses: { 'acc-u1': [expense('e1', 'acc-u1')] },
  });
  const res = await sync.runForUser('u1', NOW);
  expect(res).toEqual({ paid: 0, suggested: 0 });
  expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
  expect(prisma.reminderStatus.update).not.toHaveBeenCalled();
});

test('respects dismissed expense ids', async () => {
  const { sync, prisma } = build({
    rows: [{ itemKey: dl.id, status: 'open', source: 'manual', dismissedExpenseIds: ['e1'] }],
    expenses: { 'acc-u1': [expense('e1', 'acc-u1')] },
  });
  const res = await sync.runForUser('u1', NOW);
  expect(res).toEqual({ paid: 0, suggested: 0 });
  expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
  expect(prisma.reminderStatus.update).not.toHaveBeenCalled();
});

test('upgrades a suggested row to paid', async () => {
  const { sync, prisma } = build({
    rows: [{ itemKey: dl.id, status: 'suggested', source: 'ai_budget', dismissedExpenseIds: [] }],
    expenses: { 'acc-u1': [expense('e1', 'acc-u1')] },
  });
  const res = await sync.runForUser('u1', NOW);
  expect(res.paid).toBe(1);
  expect(prisma.reminderStatus.update.mock.calls[0][0].data).toMatchObject({ status: 'paid', source: 'ai_budget' });
});

test('org scope unions member mirrors and de-duplicates by account and external id', async () => {
  const dup = expense('e1', 'shared');
  const { sync, prisma, repo, accounts } = build({
    scope: { type: 'organization', id: 'org1' },
    orgMembers: ['u1', 'u2'],
    expenses: { shared: [dup] },
  });
  accounts.getCompanyAccount.mockImplementation(async () => ({ id: 'shared' }) as any);
  const res = await sync.runForUser('u1', NOW);
  expect(repo.listMirrorExpenses).toHaveBeenCalledTimes(2);
  expect(res.paid).toBe(1);
  expect(prisma.reminderStatus.create).toHaveBeenCalledTimes(1);
  expect(prisma.reminderStatus.create.mock.calls[0][0].data).toMatchObject({ scopeType: 'organization', scopeId: 'org1' });
});

test('runForAllConnected processes each scope once', async () => {
  const { sync, reminders, accounts } = build({ scope: { type: 'organization', id: 'org1' }, orgMembers: ['u1', 'u2'] });
  await sync.runForAllConnected(NOW);
  expect(reminders.resolveScope).toHaveBeenCalledTimes(2);
  // one scope run = one company-account lookup per org member
  expect(accounts.getCompanyAccount).toHaveBeenCalledTimes(2);
});
