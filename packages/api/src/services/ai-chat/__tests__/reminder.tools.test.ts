import { createReminderTools } from '../tools/reminder.tools';
import { ReminderNotFoundError, ReminderValidationError } from '../../reminders/reminders.types';
import type { ReminderItem } from '../../reminders/reminders.types';

const item = (over: Partial<ReminderItem> = {}): ReminderItem => ({
  key: 'tax:vat-7-2026-12-25', kind: 'tax', ruleGroup: 'vat-7', title: 'VAT-7', date: '2026-12-25', daysUntil: 5,
  urgency: 'soon', status: 'open', canOptOut: true, ...over,
});

let svc: { list: jest.Mock; setStatus: jest.Mock; createCustom: jest.Mock; setOptOut: jest.Mock };

beforeEach(() => {
  svc = {
    list: jest.fn().mockResolvedValue({ items: [], hidden: [], hints: [] }),
    setStatus: jest.fn().mockResolvedValue(undefined),
    createCustom: jest.fn().mockResolvedValue(undefined),
    setOptOut: jest.fn().mockResolvedValue(undefined),
  };
});

const tools = (locale: 'pl' | 'en' | 'ru' = 'en') =>
  Object.fromEntries(createReminderTools(svc as never, 'u1', locale).map((t: any) => [t.name, t])) as Record<string, any>;

test('tool names', () => {
  expect(Object.keys(tools()).sort()).toEqual(['add_reminder', 'get_reminders', 'set_reminder_applicable', 'set_reminder_status']);
});

test('get_reminders lists with window and formats marks, keys, hidden', async () => {
  svc.list.mockResolvedValue({
    items: [
      item({ status: 'done' }),
      item({ key: 'k-paid', title: 'ZUS', status: 'paid' }),
      item({ key: 'k-sug', title: 'CIT', status: 'suggested' }),
      item({ key: 'k-open', title: 'PIT-4', daysUntil: -2, urgency: 'overdue' }),
    ],
    hidden: [{ ruleGroup: 'cit', label: 'CIT' }],
    hints: [],
  });
  const out = String(await tools().get_reminders.invoke({ daysAhead: 10 }));
  expect(svc.list).toHaveBeenCalledWith('u1', expect.objectContaining({ locale: 'en', to: expect.any(Date) }));
  expect(out).toContain('✅');
  expect(out).toContain('💳');
  expect(out).toContain('❓');
  expect(out).toContain('⏳');
  expect(out).toContain('`tax:vat-7-2026-12-25`');
  expect(out).toContain('`k-sug`');
  expect(out).toContain('Hidden');
});

test('get_reminders empty is localized', async () => {
  expect(String(await tools('en').get_reminders.invoke({}))).toMatch(/No reminders/i);
  expect(String(await tools('pl').get_reminders.invoke({}))).toMatch(/przypomnie/i);
  expect(String(await tools('ru').get_reminders.invoke({}))).toMatch(/напоминани/i);
});

test('get_reminders rejects daysAhead out of range', async () => {
  await expect(tools().get_reminders.invoke({ daysAhead: 500 })).rejects.toBeTruthy();
});

test('set_reminder_status calls service', async () => {
  await tools().set_reminder_status.invoke({ key: 'k1', status: 'done' });
  expect(svc.setStatus).toHaveBeenCalledWith('u1', 'k1', 'done');
});

test('set_reminder_status returns localized error for unknown key', async () => {
  svc.setStatus.mockRejectedValue(new ReminderNotFoundError());
  const out = String(await tools('pl').set_reminder_status.invoke({ key: 'zzz', status: 'done' }));
  expect(out).toMatch(/^Error|^Błąd/i);
});

test('add_reminder calls service and surfaces validation errors', async () => {
  await tools().add_reminder.invoke({ title: 'Pay rent', date: '2026-12-31', repeat: 'monthly' });
  expect(svc.createCustom).toHaveBeenCalledWith('u1', expect.objectContaining({ title: 'Pay rent', date: '2026-12-31', repeat: 'monthly' }));
  svc.createCustom.mockRejectedValue(new ReminderValidationError('bad date'));
  const out = String(await tools().add_reminder.invoke({ title: 'x', date: '2026-02-30' }));
  expect(out).toContain('bad date');
});

test('set_reminder_applicable maps applicable to optedOut and rejects unknown group', async () => {
  await tools().set_reminder_applicable.invoke({ ruleGroup: 'cit', applicable: false });
  expect(svc.setOptOut).toHaveBeenCalledWith('u1', 'cit', true);
  await tools().set_reminder_applicable.invoke({ ruleGroup: 'pit-4', applicable: true });
  expect(svc.setOptOut).toHaveBeenCalledWith('u1', 'pit-4', false);
  await expect(tools().set_reminder_applicable.invoke({ ruleGroup: 'nope', applicable: true })).rejects.toBeTruthy();
});

describe('REMINDER_TOOL_NAMES', () => {
  it('matches the names of the created tools', () => {
    const { REMINDER_TOOL_NAMES } = jest.requireActual('../tools/reminder.tools');
    const tools = createReminderTools(svc as never, 'u1', 'en');
    expect(tools.map(t => t.name)).toEqual([...REMINDER_TOOL_NAMES]);
  });
});
