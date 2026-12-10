import { RemindersService } from '../reminders.service';
import { ReminderNotFoundError, ReminderValidationError } from '../reminders.types';
import { TaxCalendarService } from '../../tax-calendar.service';

const U = '11111111-1111-1111-1111-111111111111';
const ORG = '22222222-2222-2222-2222-222222222222';
const CID = '33333333-3333-3333-3333-333333333333';
const NOW = new Date(2026, 5, 10); // 10 Jun 2026 local

function makeDeps() {
  const prisma: any = {
    user: { findUnique: jest.fn().mockResolvedValue({ organizationId: null, orgMembershipStatus: 'active' }) },
    reminderStatus: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    reminderRuleOptOut: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    reminderHint: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
    customReminder: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: CID, ...data })),
      update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: CID, ...data })),
    },
  };
  const wfirma = {
    findTerms: jest.fn().mockResolvedValue([]),
    getCompanyData: jest.fn().mockResolvedValue({ vatPayer: true }),
  };
  const wfirmaFactory: any = {
    hasUserCredentials: jest.fn().mockResolvedValue(true),
    getServiceForUser: jest.fn().mockResolvedValue(wfirma),
  };
  const svc = new RemindersService({
    prisma,
    taxCalendar: new TaxCalendarService(),
    wfirmaFactory,
    now: () => NOW,
  });
  return { prisma, wfirma, wfirmaFactory, svc };
}

const keysOf = (r: { items: { key: string }[] }) => r.items.map((i) => i.key);

describe('RemindersService.resolveScope', () => {
  it('uses the organization when membership is active', async () => {
    const { prisma, svc } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({ organizationId: ORG, orgMembershipStatus: 'active' });
    expect(await svc.resolveScope(U)).toEqual({ type: 'organization', id: ORG });
  });
  it('falls back to the user when membership is pending', async () => {
    const { prisma, svc } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({ organizationId: ORG, orgMembershipStatus: 'pending' });
    expect(await svc.resolveScope(U)).toEqual({ type: 'user', id: U });
  });
  it('falls back to the user without an organization', async () => {
    const { svc } = makeDeps();
    expect(await svc.resolveScope(U)).toEqual({ type: 'user', id: U });
  });
});

describe('RemindersService.list', () => {
  it('merges tax, custom and wFirma term items with keys', async () => {
    const { prisma, wfirma, svc } = makeDeps();
    prisma.customReminder.findMany.mockResolvedValue([
      { id: CID, userId: U, title: 'Call bank', note: 'n', date: new Date('2026-06-12T00:00:00Z'), repeat: 'none' },
    ]);
    wfirma.findTerms.mockResolvedValue([{ id: '77', date: new Date('2026-06-15T00:00:00Z'), description: 'Meeting' }]);
    const res = await svc.list(U, { locale: 'en', now: NOW });
    const keys = keysOf(res);
    expect(keys).toContain(`custom:${CID}:2026-06-12`);
    expect(keys).toContain('wfirma-term:77:2026-06-15');
    expect(keys.some((k) => k.startsWith('vat-7-2026-'))).toBe(true);
    const custom = res.items.find((i) => i.kind === 'custom')!;
    expect(custom).toMatchObject({ title: 'Call bank', daysUntil: 2, urgency: 'urgent', canOptOut: false, customId: CID });
    const tax = res.items.find((i) => i.kind === 'tax')!;
    expect(tax.canOptOut).toBe(true);
    expect(tax.ruleGroup).toBeDefined();
  });

  it('hides opted-out groups (cit hides CIT and CIT-8)', async () => {
    const { prisma, svc } = makeDeps();
    prisma.reminderRuleOptOut.findMany.mockResolvedValue([{ ruleGroup: 'cit' }]);
    const res = await svc.list(U, { locale: 'en', now: NOW, from: new Date(2026, 0, 1), to: new Date(2026, 11, 31) });
    expect(res.items.some((i) => i.ruleGroup === 'cit')).toBe(false);
    expect(res.items.some((i) => i.key.startsWith('cit-'))).toBe(false);
    expect(res.items.some((i) => i.key.startsWith('cit-8-'))).toBe(false);
    expect(res.hidden).toEqual([{ ruleGroup: 'cit', label: 'CIT' }]);
  });

  it('applies status rows and sorts open items before done', async () => {
    const { prisma, svc } = makeDeps();
    const all = await svc.list(U, { locale: 'en', now: NOW });
    const first = all.items[0];
    prisma.reminderStatus.findMany.mockResolvedValue([
      { itemKey: first.key, status: 'paid', source: 'ai_budget', evidence: { externalId: 'e1' } },
    ]);
    const res = await svc.list(U, { locale: 'en', now: NOW });
    const item = res.items.find((i) => i.key === first.key)!;
    expect(item).toMatchObject({ status: 'paid', statusSource: 'ai_budget', evidence: { externalId: 'e1' } });
    expect(res.items[res.items.length - 1].key).toBe(first.key);
  });

  it('reports a status=open row as open', async () => {
    const { prisma, svc } = makeDeps();
    const all = await svc.list(U, { locale: 'en', now: NOW });
    prisma.reminderStatus.findMany.mockResolvedValue([
      { itemKey: all.items[0].key, status: 'open', source: 'ai_budget', evidence: null, dismissedExpenseIds: ['x'] },
    ]);
    const res = await svc.list(U, { locale: 'en', now: NOW });
    expect(res.items.find((i) => i.key === all.items[0].key)!.status).toBe('open');
  });

  it('still returns tax and custom items when wFirma throws, without hint', async () => {
    const { prisma, wfirmaFactory, svc } = makeDeps();
    wfirmaFactory.getServiceForUser.mockRejectedValue(new Error('boom'));
    prisma.customReminder.findMany.mockResolvedValue([
      { id: CID, userId: U, title: 'X', note: null, date: new Date('2026-06-12T00:00:00Z'), repeat: 'none' },
    ]);
    const res = await svc.list(U, { locale: 'en', now: NOW });
    expect(res.items.some((i) => i.kind === 'tax')).toBe(true);
    expect(res.items.some((i) => i.kind === 'custom')).toBe(true);
    expect(res.hints).toEqual([]);
  });

  it('shows the not-vat-payer hint only for vatPayer=false without a dismissed row', async () => {
    const { prisma, wfirma, svc } = makeDeps();
    expect((await svc.list(U, { locale: 'en', now: NOW })).hints).toEqual([]);
    wfirma.getCompanyData.mockResolvedValue({ vatPayer: false });
    // vatPayer is cached ~10 min per user: read again after the cache expired
    const later = new Date(NOW.getTime() + 11 * 60_000);
    expect((await svc.list(U, { locale: 'en', now: later })).hints).toEqual([{ key: 'not-vat-payer' }]);
    prisma.reminderHint.findUnique.mockResolvedValue({ id: 'h' });
    expect((await svc.list(U, { locale: 'en', now: NOW })).hints).toEqual([]);
    prisma.reminderHint.findUnique.mockResolvedValue(null);
    prisma.reminderRuleOptOut.findMany.mockResolvedValue([{ ruleGroup: 'vat-7' }]);
    expect((await svc.list(U, { locale: 'en', now: NOW })).hints).toEqual([]);
  });
});

describe('RemindersService.setStatus', () => {
  const taxKey = 'vat-7-2026-06-25';

  it('done upserts a manual row in the resolved scope', async () => {
    const { prisma, svc } = makeDeps();
    await svc.setStatus(U, taxKey, 'done');
    const arg = prisma.reminderStatus.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ scopeType_scopeId_itemKey: { scopeType: 'user', scopeId: U, itemKey: taxKey } });
    expect(arg.create).toMatchObject({ status: 'done', source: 'manual', itemKey: taxKey });
  });

  it('open on a manual row deletes it', async () => {
    const { prisma, svc } = makeDeps();
    prisma.reminderStatus.findUnique.mockResolvedValue({ id: 'r', source: 'manual', status: 'done', dismissedExpenseIds: [] });
    await svc.setStatus(U, taxKey, 'open');
    expect(prisma.reminderStatus.delete).toHaveBeenCalled();
  });

  it('open on an ai_budget row remembers the evidence expense id', async () => {
    const { prisma, svc } = makeDeps();
    prisma.reminderStatus.findUnique.mockResolvedValue({
      id: 'r', source: 'ai_budget', status: 'paid', evidence: { externalId: 'e9' }, dismissedExpenseIds: ['e1'],
    });
    await svc.setStatus(U, taxKey, 'open');
    const arg = prisma.reminderStatus.update.mock.calls[0][0];
    expect(arg.data).toMatchObject({ status: 'open', dismissedExpenseIds: ['e1', 'e9'] });
    expect(prisma.reminderStatus.delete).not.toHaveBeenCalled();
  });

  it('rejects malformed and non-existent keys', async () => {
    const { svc } = makeDeps();
    await expect(svc.setStatus(U, 'garbage', 'done')).rejects.toBeInstanceOf(ReminderValidationError);
    await expect(svc.setStatus(U, 'nope-2026-06-25', 'done')).rejects.toBeInstanceOf(ReminderValidationError);
  });

  it('accepts wfirma term keys without calling wFirma', async () => {
    const { prisma, wfirmaFactory, svc } = makeDeps();
    await svc.setStatus(U, 'wfirma-term:77:2026-06-15', 'done');
    expect(prisma.reminderStatus.upsert).toHaveBeenCalled();
    expect(wfirmaFactory.getServiceForUser).not.toHaveBeenCalled();
  });

  it('custom keys use user scope and must belong to the user', async () => {
    const { prisma, svc } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({ organizationId: ORG, orgMembershipStatus: 'active' });
    const key = `custom:${CID}:2026-06-12`;
    await expect(svc.setStatus(U, key, 'done')).rejects.toBeInstanceOf(ReminderNotFoundError);
    prisma.customReminder.findFirst.mockResolvedValue({ id: CID, userId: U, date: new Date('2026-06-12T00:00:00Z'), repeat: 'none' });
    await svc.setStatus(U, key, 'done');
    expect(prisma.customReminder.findFirst.mock.calls[0][0].where).toMatchObject({ id: CID, userId: U, deletedAt: null });
    expect(prisma.reminderStatus.upsert.mock.calls[0][0].create).toMatchObject({ scopeType: 'user', scopeId: U });
  });

  it('rejects a custom key whose date is not an occurrence', async () => {
    const { prisma, svc } = makeDeps();
    prisma.customReminder.findFirst.mockResolvedValue({ id: CID, userId: U, date: new Date('2026-06-12T00:00:00Z'), repeat: 'none' });
    await expect(svc.setStatus(U, `custom:${CID}:2026-06-13`, 'done')).rejects.toBeInstanceOf(ReminderValidationError);
  });
});

describe('suggestions, opt-outs, hints, customs', () => {
  const key = 'vat-7-2026-06-25';

  it('confirmSuggestion turns suggested into paid, keeps evidence and records the acting user', async () => {
    const { prisma, svc } = makeDeps();
    prisma.reminderStatus.findUnique.mockResolvedValue({ id: 'r', status: 'suggested', source: 'ai_budget', evidence: { externalId: 'e1' }, dismissedExpenseIds: [] });
    await svc.confirmSuggestion(U, key);
    expect(prisma.reminderStatus.update.mock.calls[0][0].data).toEqual({ status: 'paid', setByUserId: U });
  });

  it('rejectSuggestion opens the item and dismisses the expense', async () => {
    const { prisma, svc } = makeDeps();
    prisma.reminderStatus.findUnique.mockResolvedValue({ id: 'r', status: 'suggested', source: 'ai_budget', evidence: { externalId: 'e1' }, dismissedExpenseIds: [] });
    await svc.rejectSuggestion(U, key);
    expect(prisma.reminderStatus.update.mock.calls[0][0].data).toMatchObject({ status: 'open', dismissedExpenseIds: ['e1'] });
  });

  it('confirmSuggestion on a non-suggested item fails', async () => {
    const { prisma, svc } = makeDeps();
    prisma.reminderStatus.findUnique.mockResolvedValue({ id: 'r', status: 'done', source: 'manual', dismissedExpenseIds: [] });
    await expect(svc.confirmSuggestion(U, key)).rejects.toBeInstanceOf(ReminderValidationError);
  });

  it('setOptOut upserts / deletes and validates the group', async () => {
    const { prisma, svc } = makeDeps();
    await svc.setOptOut(U, 'cit', true);
    expect(prisma.reminderRuleOptOut.upsert).toHaveBeenCalled();
    await svc.setOptOut(U, 'cit', false);
    expect(prisma.reminderRuleOptOut.deleteMany).toHaveBeenCalled();
    await expect(svc.setOptOut(U, 'bogus', true)).rejects.toBeInstanceOf(ReminderValidationError);
  });

  it('dismissHint upserts a known hint only', async () => {
    const { prisma, svc } = makeDeps();
    await svc.dismissHint(U, 'not-vat-payer');
    expect(prisma.reminderHint.upsert).toHaveBeenCalled();
    await expect(svc.dismissHint(U, 'x')).rejects.toBeInstanceOf(ReminderValidationError);
  });

  it('createCustom validates input and stores a UTC date', async () => {
    const { prisma, svc } = makeDeps();
    await svc.createCustom(U, { title: ' Pay rent ', date: '2026-07-01', repeat: 'monthly' });
    expect(prisma.customReminder.create.mock.calls[0][0].data).toMatchObject({
      userId: U, title: 'Pay rent', repeat: 'monthly', date: new Date('2026-07-01T00:00:00.000Z'),
    });
    await expect(svc.createCustom(U, { title: '', date: '2026-07-01' })).rejects.toBeInstanceOf(ReminderValidationError);
    await expect(svc.createCustom(U, { title: 'x', date: '2026-02-31' })).rejects.toBeInstanceOf(ReminderValidationError);
    await expect(svc.createCustom(U, { title: 'x'.repeat(121), date: '2026-07-01' })).rejects.toBeInstanceOf(ReminderValidationError);
  });

  it('updateCustom / deleteCustom only touch own rows', async () => {
    const { prisma, svc } = makeDeps();
    await expect(svc.updateCustom(U, CID, { title: 'n' })).rejects.toBeInstanceOf(ReminderNotFoundError);
    await expect(svc.deleteCustom(U, CID)).rejects.toBeInstanceOf(ReminderNotFoundError);
    prisma.customReminder.findFirst.mockResolvedValue({ id: CID, userId: U });
    await svc.deleteCustom(U, CID);
    expect(prisma.customReminder.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
  });
});

describe('RemindersService.dueForNotification', () => {
  it('returns open/suggested tax and custom items on the target date only', async () => {
    const { prisma, wfirma, svc } = makeDeps();
    prisma.customReminder.findMany.mockResolvedValue([
      { id: CID, userId: U, title: 'X', note: null, date: new Date('2026-06-25T00:00:00Z'), repeat: 'none' },
    ]);
    wfirma.findTerms.mockResolvedValue([{ id: '1', date: new Date('2026-06-25T00:00:00Z'), description: 'T' }]);
    const items = await svc.dueForNotification(U, new Date(2026, 5, 25), 'en');
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((i) => i.date === '2026-06-25' && i.kind !== 'wfirma_term')).toBe(true);
    expect(items.some((i) => i.kind === 'custom')).toBe(true);
  });
});

describe('RemindersService month-shifted deadlines', () => {
  it('dueForNotification includes deadlines shifted into the next month', async () => {
    const { svc } = makeDeps();
    const items = await svc.dueForNotification(U, new Date(2026, 1, 2), 'en');
    expect(items.map((i) => i.key)).toContain('pit-4r-2026-01-31');
  });
});

describe('RemindersService wFirma data (I2)', () => {
  const term = { id: '77', date: new Date('2026-06-15T00:00:00Z'), description: 'Meeting' };
  const at = (mins: number) => new Date(NOW.getTime() + mins * 60_000);

  it('dueForNotification never calls wFirma and still returns tax and custom items', async () => {
    const { prisma, wfirma, wfirmaFactory, svc } = makeDeps();
    prisma.customReminder.findMany.mockResolvedValue([
      { id: CID, userId: U, title: 'X', note: null, date: new Date('2026-06-25T00:00:00Z'), repeat: 'none' },
    ]);
    const items = await svc.dueForNotification(U, new Date(2026, 5, 25), 'en');
    expect(wfirmaFactory.hasUserCredentials).not.toHaveBeenCalled();
    expect(wfirmaFactory.getServiceForUser).not.toHaveBeenCalled();
    expect(wfirma.findTerms).not.toHaveBeenCalled();
    expect(items.some((i) => i.kind === 'custom')).toBe(true);
    expect(items.some((i) => i.kind === 'tax')).toBe(true);
  });

  it('list with includeWfirma=false skips wFirma and shows no hint', async () => {
    const { wfirma, wfirmaFactory, svc } = makeDeps();
    wfirma.getCompanyData.mockResolvedValue({ vatPayer: false });
    const res = await svc.list(U, { locale: 'en', now: NOW, includeWfirma: false });
    expect(wfirmaFactory.getServiceForUser).not.toHaveBeenCalled();
    expect(res.hints).toEqual([]);
  });

  it('caches terms and vatPayer per user for about 10 minutes', async () => {
    const { wfirma, svc } = makeDeps();
    wfirma.findTerms.mockResolvedValue([term]);
    wfirma.getCompanyData.mockResolvedValue({ vatPayer: false });
    const r1 = await svc.list(U, { locale: 'en', now: at(0) });
    const r2 = await svc.list(U, { locale: 'en', now: at(9) });
    expect(wfirma.findTerms).toHaveBeenCalledTimes(1);
    expect(wfirma.getCompanyData).toHaveBeenCalledTimes(1);
    for (const r of [r1, r2]) {
      expect(keysOf(r)).toContain('wfirma-term:77:2026-06-15');
      expect(r.hints).toEqual([{ key: 'not-vat-payer' }]);
    }
    await svc.list(U, { locale: 'en', now: at(11) });
    expect(wfirma.findTerms).toHaveBeenCalledTimes(2);
  });

  it('does not share the cache between users', async () => {
    const { wfirma, svc } = makeDeps();
    await svc.list(U, { locale: 'en', now: NOW });
    await svc.list('44444444-4444-4444-4444-444444444444', { locale: 'en', now: NOW });
    expect(wfirma.findTerms).toHaveBeenCalledTimes(2);
  });

  it('a wFirma failure is not cached and never breaks the list', async () => {
    const { wfirma, wfirmaFactory, svc } = makeDeps();
    wfirma.findTerms.mockResolvedValue([term]);
    wfirmaFactory.getServiceForUser.mockRejectedValueOnce(new Error('boom'));
    const r1 = await svc.list(U, { locale: 'en', now: NOW });
    expect(r1.items.some((i) => i.kind === 'tax')).toBe(true);
    expect(r1.items.some((i) => i.kind === 'wfirma_term')).toBe(false);
    const r2 = await svc.list(U, { locale: 'en', now: NOW });
    expect(keysOf(r2)).toContain('wfirma-term:77:2026-06-15');
  });
});

describe('RemindersService custom anchor (I3)', () => {
  it('custom items carry the stored anchor date, not the occurrence', async () => {
    const { prisma, svc } = makeDeps();
    prisma.customReminder.findMany.mockResolvedValue([
      { id: CID, userId: U, title: 'Rent', note: null, date: new Date('2026-05-12T00:00:00Z'), repeat: 'monthly' },
    ]);
    const res = await svc.list(U, { locale: 'en', now: NOW });
    const customs = res.items.filter((i) => i.kind === 'custom');
    expect(customs.map((i) => i.date)).toEqual(expect.arrayContaining(['2026-06-12', '2026-07-12']));
    expect(customs.every((i) => i.customDate === '2026-05-12')).toBe(true);
    expect(res.items.filter((i) => i.kind !== 'custom').every((i) => i.customDate === undefined)).toBe(true);
  });
});
