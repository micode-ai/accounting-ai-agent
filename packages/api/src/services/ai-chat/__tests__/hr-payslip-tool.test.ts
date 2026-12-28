import { createGetPayslipTool, PayslipCollector, PAYSLIP_TOOL_NAME } from '../tools/hr-payslip.tool';
import { HrAdminOnlyError } from '../../hr/hr-access';
import type { PayslipLookup } from '../../hr/payslip/lookup';
import en from '../../../i18n/locales/en.json';
import pl from '../../../i18n/locales/pl.json';
import ru from '../../../i18n/locales/ru.json';
import { logger } from '../../../utils/logger';

jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const hrOf = (result: PayslipLookup | Error) => ({
  findPayslips: jest.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  }),
});
const make = (hr: ReturnType<typeof hrOf>, audiencePrivate = true, collector = new PayslipCollector()) => ({
  tool: createGetPayslipTool(hr as never, 'u1', 'en', { audiencePrivate, collector }),
  collector,
});

beforeEach(() => jest.clearAllMocks());

describe('get_payslip tool', () => {
  it('is named get_payslip', () => {
    expect(make(hrOf({ status: 'not_found' })).tool.name).toBe(PAYSLIP_TOOL_NAME);
    expect(PAYSLIP_TOOL_NAME).toBe('get_payslip');
  });

  it('own payslip: attaches the record and the text has no figures but the period', async () => {
    const hr = hrOf({ status: 'ok', employeeName: null, period: '2026-11', attachments: [{ kind: 'record', recordId: 'r1', period: '2026-11' }] });
    const { tool, collector } = make(hr);
    const text: string = await tool.invoke({});
    expect(text).toBe('Your payslip for 2026-11 is attached as a PDF.');
    expect(text.replace('2026-11', '')).not.toMatch(/\d/);
    expect(collector.list()).toEqual([{ kind: 'record', recordId: 'r1', period: '2026-11' }]);
    expect(hr.findPayslips).toHaveBeenCalledWith('u1', { employee: undefined, period: undefined, wholeMonth: undefined });
  });

  it('named and whole-month texts', async () => {
    expect(await make(hrOf({ status: 'ok', employeeName: 'Anna Nowak', period: '2026-11', attachments: [] })).tool.invoke({ employee: 'Anna' }))
      .toBe('Payslip of Anna Nowak for 2026-11 is attached as a PDF.');
    expect(await make(hrOf({ status: 'ok', employeeName: null, period: '2026-11', attachments: [{ kind: 'month', period: '2026-11' }] })).tool.invoke({ wholeMonth: true }))
      .toBe('All payslips for 2026-11 are attached as one PDF.');
  });

  it('outside a private chat: no lookup, no attachment, no name', async () => {
    const hr = hrOf({ status: 'ok', employeeName: 'Anna Nowak', period: '2026-11', attachments: [{ kind: 'record', recordId: 'r1', period: '2026-11' }] });
    const { tool, collector } = make(hr, false);
    const text: string = await tool.invoke({ employee: 'Anna Nowak' });
    expect(text).toBe('I send payslips only in a private chat with the bot.');
    expect(hr.findPayslips).not.toHaveBeenCalled();
    expect(collector.list()).toEqual([]);
  });

  it('ambiguous: lists the names, marks former ones, attaches nothing', async () => {
    const { tool, collector } = make(hrOf({ status: 'ambiguous', candidates: [{ name: 'Anna Nowak', former: false }, { name: 'Anna Lis', former: true }] }));
    expect(await tool.invoke({ employee: 'Anna' })).toBe('Several employees match that name: Anna Nowak, Anna Lis (former). Which one do you mean?');
    expect(collector.list()).toEqual([]);
  });

  it('a single partial match is offered back, nothing attached', async () => {
    const { tool, collector } = make(hrOf({ status: 'ambiguous', candidates: [{ name: 'Anna Nowakowska', former: false }] }));
    expect(await tool.invoke({ employee: 'Anna Nowak' })).toBe('Did you mean Anna Nowakowska? Please confirm with the full name.');
    expect(collector.list()).toEqual([]);
  });

  it('the name hint tells the model to pass the name as written in the card', () => {
    const schema = make(hrOf({ status: 'not_found' })).tool.schema as { shape: { employee: { description?: string } } };
    expect(schema.shape.employee.description).toMatch(/as written in the HR card/);
  });

  it('the Polish former label is not gendered', () => {
    expect(pl.hr.payslipChat.former).toBe('były/a');
  });

  it('the other statuses', async () => {
    const t = async (r: PayslipLookup) => make(hrOf(r)).tool.invoke({});
    expect(await t({ status: 'no_linked_card', canAskOthers: false })).toBe(en.hr.payslipChat.noLinkedCard);
    expect(await t({ status: 'no_linked_card', canAskOthers: true })).toBe(en.hr.payslipChat.noLinkedCardAdmin);
    expect(await t({ status: 'not_found' })).toBe(en.hr.payslipChat.notFound);
    expect(await t({ status: 'no_record', period: '2026-11', latestPeriod: '2026-10' })).toBe('There is no payslip for 2026-11; the latest one is for 2026-10.');
    expect(await t({ status: 'no_record', period: '2026-12', latestPeriod: null })).toBe('There is no payslip for 2026-12.');
    expect(await t({ status: 'empty_month', period: '2026-05' })).toBe('There are no payslips for 2026-05.');
    expect(await t({ status: 'admin_only' })).toBe(en.hr.adminOnly);
  });

  it('access errors map to their text; other errors log the kind only', async () => {
    expect(await make(hrOf(new HrAdminOnlyError())).tool.invoke({})).toBe(en.hr.adminOnly);
    expect(await make(hrOf(new Error('Anna Nowak 5000'))).tool.invoke({})).toMatch(/^Error: /);
    expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain('Anna');
  });

  it('collector de-duplicates repeated calls', () => {
    const c = new PayslipCollector();
    c.add({ kind: 'record', recordId: 'r1', period: '2026-11' });
    c.add({ kind: 'record', recordId: 'r1', period: '2026-11' });
    c.add({ kind: 'month', period: '2026-11' });
    c.add({ kind: 'month', period: '2026-11' });
    expect(c.list()).toHaveLength(2);
  });

  it('rejects a malformed period', async () => {
    await expect(make(hrOf({ status: 'not_found' })).tool.invoke({ period: '2026-13' })).rejects.toThrow();
  });

  it('pl and ru have every key of en', () => {
    const keys = Object.keys(en.hr.payslipChat).sort();
    expect(Object.keys(pl.hr.payslipChat).sort()).toEqual(keys);
    expect(Object.keys(ru.hr.payslipChat).sort()).toEqual(keys);
  });
});
