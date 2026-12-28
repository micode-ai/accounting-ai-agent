import { createAddHRContractTool, createUpdateHRContractTool } from '../tools/hr-contracts.tools';
import { createMarkPayrollPaidTool } from '../tools/hr-payroll.tools';
import { createUpdateAbsenceTool, createGetVacationBalanceTool } from '../tools/hr-absences.tools';

const contract = {
  id: 'c1', employeeId: 'e1', type: 'board_resolution', status: 'active', startDate: new Date('2026-01-01'),
  baseSalaryGross: 10000, pit2Filed: false, employee: { firstName: 'Jan', lastName: 'Kowalski' },
};

describe('add_hr_contract', () => {
  it('passes pit2Filed to the service', async () => {
    const hr = { createContract: jest.fn().mockResolvedValue(contract) };
    await createAddHRContractTool(hr as any, 'u1', 'en').invoke({
      employeeId: 'e1', type: 'board_resolution', startDate: '2026-01-01', baseSalaryGross: 10000, pit2Filed: false,
    });
    expect(hr.createContract).toHaveBeenCalledWith('u1', expect.objectContaining({ pit2Filed: false }));
  });
});

describe('update_hr_contract', () => {
  it('updates only the given fields', async () => {
    const hr = { updateContract: jest.fn().mockResolvedValue(contract) };
    const out = String(await createUpdateHRContractTool(hr as any, 'u1', 'en').invoke({ id: 'c1', baseSalaryGross: 12000, pit2Filed: true }));
    expect(hr.updateContract).toHaveBeenCalledWith('u1', 'c1', { baseSalaryGross: 12000, pit2Filed: true });
    expect(out).toContain('Updated');
  });

  it('converts dates', async () => {
    const hr = { updateContract: jest.fn().mockResolvedValue(contract) };
    await createUpdateHRContractTool(hr as any, 'u1', 'en').invoke({ id: 'c1', endDate: '2026-12-31' });
    expect(hr.updateContract).toHaveBeenCalledWith('u1', 'c1', { endDate: new Date('2026-12-31') });
  });

  it('reports a contract of another user as not found', async () => {
    const hr = { updateContract: jest.fn().mockResolvedValue(null) };
    const out = String(await createUpdateHRContractTool(hr as any, 'u1', 'en').invoke({ id: 'cx', baseSalaryGross: 1 }));
    expect(out).toMatch(/not found/i);
  });
});

describe('mark_payroll_paid', () => {
  it('marks a record paid on the given date', async () => {
    const hr = { markPayrollPaid: jest.fn().mockResolvedValue({ id: 'pr1', period: '2026-11', paidAt: new Date('2026-12-10') }) };
    const out = String(await createMarkPayrollPaidTool(hr as any, 'u1', 'en').invoke({ id: 'pr1', paidAt: '2026-12-10' }));
    expect(hr.markPayrollPaid).toHaveBeenCalledWith('u1', 'pr1', true, new Date('2026-12-10'));
    expect(out).toContain('2026-11');
    expect(out).toContain('2026-12-10');
  });

  it('unmarks when paid is false', async () => {
    const hr = { markPayrollPaid: jest.fn().mockResolvedValue({ id: 'pr1', period: '2026-11', paidAt: null }) };
    await createMarkPayrollPaidTool(hr as any, 'u1', 'en').invoke({ id: 'pr1', paid: false });
    expect(hr.markPayrollPaid).toHaveBeenCalledWith('u1', 'pr1', false, undefined);
  });

  it('reports a record of another user as not found', async () => {
    const hr = { markPayrollPaid: jest.fn().mockResolvedValue(null) };
    expect(String(await createMarkPayrollPaidTool(hr as any, 'u1', 'en').invoke({ id: 'x' }))).toMatch(/not found/i);
  });
});

describe('update_absence', () => {
  it('updates the given fields', async () => {
    const absence = { id: 'a1', type: 'vacation', startDate: new Date('2026-07-01'), endDate: new Date('2026-07-10'), businessDays: 8, approved: true, employee: { firstName: 'Jan', lastName: 'Kowalski' } };
    const hr = { updateAbsence: jest.fn().mockResolvedValue(absence) };
    const out = String(await createUpdateAbsenceTool(hr as any, 'u1', 'en').invoke({ id: 'a1', approved: true, businessDays: 8 }));
    expect(hr.updateAbsence).toHaveBeenCalledWith('u1', 'a1', { approved: true, businessDays: 8 });
    expect(out).toContain('Updated');
  });

  it('reports an absence of another user as not found', async () => {
    const hr = { updateAbsence: jest.fn().mockResolvedValue(null) };
    expect(String(await createUpdateAbsenceTool(hr as any, 'u1', 'en').invoke({ id: 'x', approved: true }))).toMatch(/not found/i);
  });
});

describe('get_vacation_balance', () => {
  it('shows entitlement, used and remaining days with the entitlement note', async () => {
    const hr = { getVacationBalance: jest.fn().mockResolvedValue({ employeeId: 'e1', year: 2026, totalEntitlement: 20, usedDays: 7, remaining: 13 }) };
    const out = String(await createGetVacationBalanceTool(hr as any, 'u1', 'en', () => new Date('2026-12-13')).invoke({ employeeId: 'e1', entitlementDays: 20 }));
    expect(hr.getVacationBalance).toHaveBeenCalledWith('u1', 'e1', 2026, 20);
    expect(out).toContain('20');
    expect(out).toContain('7');
    expect(out).toContain('13');
    expect(out).toMatch(/10 years/);
  });
});

describe('get_vacation_balance year', () => {
  it('the default year is the Warsaw year (00:30 on 1 January in Poland is still 31 December UTC)', async () => {
    const hr = { getVacationBalance: jest.fn().mockResolvedValue(null) };
    await createGetVacationBalanceTool(hr as any, 'u1', 'en', () => new Date('2026-12-31T23:30:00Z')).invoke({ employeeId: 'e1' });
    expect(hr.getVacationBalance).toHaveBeenCalledWith('u1', 'e1', 2027, undefined);
  });
});
