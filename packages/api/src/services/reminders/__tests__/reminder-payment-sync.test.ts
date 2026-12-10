import { ReminderPaymentSync } from '../reminder-payment-sync';
import { TaxCalendarService } from '../../tax-calendar.service';
import * as matcher from '../payment-matcher';

jest.mock('../payment-matcher', () => {
  const actual = jest.requireActual('../payment-matcher');
  return { ...actual, matchTaxPayments: jest.fn(actual.matchTaxPayments) };
});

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
      updateMany: jest.fn(async () => ({ count: 1 })),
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
  expect(prisma.reminderStatus.updateMany).not.toHaveBeenCalled();
});

test('respects dismissed expense ids', async () => {
  const { sync, prisma } = build({
    rows: [{ itemKey: dl.id, status: 'open', source: 'manual', dismissedExpenseIds: ['e1'] }],
    expenses: { 'acc-u1': [expense('e1', 'acc-u1')] },
  });
  const res = await sync.runForUser('u1', NOW);
  expect(res).toEqual({ paid: 0, suggested: 0 });
  expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
  expect(prisma.reminderStatus.updateMany).not.toHaveBeenCalled();
});

test('upgrades a suggested row to paid', async () => {
  const { sync, prisma } = build({
    rows: [{ itemKey: dl.id, status: 'suggested', source: 'ai_budget', dismissedExpenseIds: [] }],
    expenses: { 'acc-u1': [expense('e1', 'acc-u1')] },
  });
  const res = await sync.runForUser('u1', NOW);
  expect(res.paid).toBe(1);
  const arg = prisma.reminderStatus.updateMany.mock.calls[0][0];
  expect(arg.where).toMatchObject({ scopeType: 'user', scopeId: 'u1', itemKey: dl.id, status: 'suggested' });
  expect(arg.data).toMatchObject({ status: 'paid', source: 'ai_budget' });
});

test('org scope unions member mirrors and de-duplicates by account and external id', async () => {
  // No OKR period: a copy that survives de-dup could claim a second VAT-7 deadline in the window.
  const dup = expense('e1', 'shared', { description: 'VAT-7' });
  const { sync, prisma, repo, accounts } = build({
    scope: { type: 'organization', id: 'org1' },
    orgMembers: ['u1', 'u2'],
    expenses: { shared: [dup] },
  });
  accounts.getCompanyAccount.mockImplementation(async () => ({ id: 'shared' }) as any);
  const res = await sync.runForUser('u1', NOW);
  expect(repo.listMirrorExpenses).toHaveBeenCalledTimes(2);
  // The matcher is one-to-one per expense, so assert on its input: the duplicate must be gone before matching.
  const passed = (matcher.matchTaxPayments as jest.Mock).mock.calls.at(-1)![1];
  expect(passed).toHaveLength(1);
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

test('a guarded update that matches no row (user changed it meanwhile) is not counted as applied', async () => {
  const { sync, prisma } = build({
    rows: [{ itemKey: dl.id, status: 'open', source: 'manual', dismissedExpenseIds: ['x'] }],
    expenses: { 'acc-u1': [expense('e1', 'acc-u1')] },
  });
  prisma.reminderStatus.updateMany.mockResolvedValue({ count: 0 });
  const res = await sync.runForUser('u1', NOW);
  expect(res).toEqual({ paid: 0, suggested: 0 });
  expect(prisma.reminderStatus.updateMany.mock.calls[0][0].where).toMatchObject({ itemKey: dl.id, status: 'open' });
});

test('a create that loses a unique-key race does not abort the remaining matches', async () => {
  const { sync, prisma } = build({
    expenses: { 'acc-u1': [expense('e1', 'acc-u1'), expense('e2', 'acc-u1', { description: 'VAT-7' })] },
  });
  const orig = prisma.reminderStatus.create.getMockImplementation();
  prisma.reminderStatus.create.mockImplementationOnce(async () => {
    throw Object.assign(new Error('unique'), { code: 'P2002' });
  });
  prisma.reminderStatus.create.mockImplementation(orig);
  const res = await sync.runForUser('u1', NOW);
  expect(prisma.reminderStatus.create.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(res.paid + res.suggested).toBe(prisma.reminderStatus.create.mock.calls.length - 1);
});

describe('cross-run evidence reuse (C1)', () => {
  const DAY = 86_400_000;
  const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const atNoon = (d: Date, days = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12);
  const first = (y: number, m: number, ruleKey: string) => {
    const x = taxCalendar.getDeadlines({ year: y, month: m }, 'en').find((d) => d.ruleKey === ruleKey);
    if (!x) throw new Error(`no ${ruleKey} in ${y}-${m}`);
    return x;
  };
  const zusNov = first(2026, 11, 'zus');
  const zusDec = first(2026, 12, 'zus');
  // Paid 3 days before the November deadline: inside the matcher window of the December one too.
  const zusExpense = expense('z1', 'acc-u1', {
    date: ymd(new Date(zusNov.date.getTime() - 3 * DAY)),
    merchant: 'ZUS',
    description: 'skladki',
  });

  test('sanity: the December deadline would take the payment if November were not there', () => {
    expect(Math.abs(zusDec.date.getTime() - zusNov.date.getTime())).toBeLessThan(35 * DAY);
  });

  test('run 1 marks paid; run 2 with the next deadline in the window writes nothing', async () => {
    const { sync, prisma } = build({ expenses: { 'acc-u1': [zusExpense] } });
    const r1 = await sync.runForUser('u1', atNoon(zusNov.date, 1));
    expect(r1.paid).toBe(1);
    expect(prisma.reminderStatus.create.mock.calls[0][0].data.itemKey).toBe(zusNov.id);

    prisma.reminderStatus.create.mockClear();
    prisma.reminderStatus.updateMany.mockClear();
    const r2 = await sync.runForUser('u1', atNoon(zusNov.date, 6));
    expect(r2).toEqual({ paid: 0, suggested: 0 });
    expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
    expect(prisma.reminderStatus.updateMany).not.toHaveBeenCalled();
  });

  test('a manually done deadline keeps its payment: the next month gets nothing', async () => {
    const { sync, prisma } = build({
      rows: [{ itemKey: zusNov.id, status: 'done', source: 'manual', dismissedExpenseIds: [] }],
      expenses: { 'acc-u1': [zusExpense] },
    });
    const res = await sync.runForUser('u1', atNoon(zusNov.date, 6));
    expect(res).toEqual({ paid: 0, suggested: 0 });
    expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
    expect(prisma.reminderStatus.updateMany).not.toHaveBeenCalled();
  });

  test('existing suggested evidence is not reused for another deadline', async () => {
    const vatNov = first(2026, 11, 'vat-7');
    const pitDec = first(2026, 12, 'pit-4');
    const usExpense = expense('s1', 'acc-u1', { date: ymd(pitDec.date), merchant: 'Urząd Skarbowy', description: '' });
    const { sync, prisma } = build({
      rows: [{
        itemKey: vatNov.id,
        status: 'suggested',
        source: 'ai_budget',
        dismissedExpenseIds: [],
        evidence: { accountId: 'acc-u1', externalId: 's1', amount: '1234.00', currency: 'PLN', date: ymd(pitDec.date), text: 'Urząd Skarbowy' },
      }],
      expenses: { 'acc-u1': [usExpense] },
    });
    const res = await sync.runForUser('u1', atNoon(pitDec.date));
    expect(res).toEqual({ paid: 0, suggested: 0 });
    expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
    expect(prisma.reminderStatus.updateMany).not.toHaveBeenCalled();
  });

  test('a payment nearest a deadline that aged out of the window is not handed to the next one', async () => {
    const early = expense('z0', 'acc-u1', {
      date: ymd(new Date(zusNov.date.getTime() - 2 * DAY)),
      merchant: 'ZUS',
      description: 'skladki',
    });
    const { sync, prisma } = build({ expenses: { 'acc-u1': [early] } });
    // zusNov is now older than the 60-day write window; zusDec is still in it.
    const res = await sync.runForUser('u1', atNoon(zusNov.date, 62));
    expect(res).toEqual({ paid: 0, suggested: 0 });
    expect(prisma.reminderStatus.create).not.toHaveBeenCalled();
  });

  test('evidence of the same external id on another account does not block', async () => {
    const { sync } = build({
      rows: [{
        itemKey: 'zus-2020-01-15', status: 'paid', source: 'ai_budget', dismissedExpenseIds: [],
        evidence: { accountId: 'other-acc', externalId: 'z1' },
      }],
      expenses: { 'acc-u1': [zusExpense] },
    });
    const res = await sync.runForUser('u1', atNoon(zusNov.date, 1));
    expect(res.paid).toBe(1);
  });
});
