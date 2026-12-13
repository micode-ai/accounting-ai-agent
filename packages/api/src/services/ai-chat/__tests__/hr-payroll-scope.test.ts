import { createGetPayrollRecordsTool } from '../tools/hr-payroll.tools';

describe('get_payroll_records scope', () => {
  it('an empty result says it does not mean nothing was paid and points to get_salary_costs', async () => {
    const hrService = { getPayrollRecords: jest.fn().mockResolvedValue({ data: [], total: 0 }) };
    const t = createGetPayrollRecordsTool(hrService as any, 'u1', 'en');
    const out = String(await t.invoke({}));
    expect(out).toContain('only payroll saved in this app');
    expect(out).toContain('does not mean that no salaries were paid');
    expect(out).toContain('get_salary_costs');
  });

  it('the description limits the tool to payroll saved in this app', () => {
    const hrService = { getPayrollRecords: jest.fn() };
    const t = createGetPayrollRecordsTool(hrService as any, 'u1', 'en');
    expect(t.description).toContain('only payroll saved in this app');
    expect(t.description).toContain('get_salary_costs');
  });
});
