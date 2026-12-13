import { createSavePayrollRecordTool, createMarkPayrollPaidTool } from '../tools/hr-payroll.tools';
import { createAddEmployeeTool, createUpdateEmployeeTool } from '../tools/hr-employees.tools';
import { HrAdminOnlyError, HrLinkError } from '../../hr/hr-access';
import { getHRTranslations } from '../../../i18n';

const t = getHRTranslations('en');

describe('HR write tools for organization members', () => {
  it('save_payroll_record returns the admin-only text', async () => {
    const hr = {
      getContractById: jest.fn().mockResolvedValue({ id: 'c1', employee: { firstName: 'Jan', lastName: 'N' } }),
      savePayrollRecord: jest.fn().mockRejectedValue(new HrAdminOnlyError()),
    };
    const out = String(await createSavePayrollRecordTool(hr as any, 'u1', 'en').invoke({ contractId: 'c1', period: '2026-05' }));
    expect(out).toContain(t.adminOnly);
  });

  it('mark_payroll_paid returns the admin-only text', async () => {
    const hr = { markPayrollPaid: jest.fn().mockRejectedValue(new HrAdminOnlyError()) };
    const out = String(await createMarkPayrollPaidTool(hr as any, 'u1', 'en').invoke({ id: 'p1' }));
    expect(out).toContain(t.adminOnly);
  });

  it('add_employee returns the admin-only text', async () => {
    const hr = { createEmployee: jest.fn().mockRejectedValue(new HrAdminOnlyError()) };
    const out = String(await createAddEmployeeTool(hr as any, 'u1', 'en').invoke({ firstName: 'A', lastName: 'B' }));
    expect(out).toContain(t.adminOnly);
  });
});

describe('update_employee linking', () => {
  const employee = { id: 'e1', firstName: 'Jan', lastName: 'Nowak', linkedUserId: 'u5' };

  it('resolves the member by email and links', async () => {
    const hr = {
      findOrgMemberByEmail: jest.fn().mockResolvedValue({ userId: 'u5', email: 'jan@x.pl', name: 'Jan Nowak' }),
      updateEmployee: jest.fn().mockResolvedValue(employee),
    };
    const out = String(await createUpdateEmployeeTool(hr as any, 'u1', 'en').invoke({ id: 'e1', linkedUserEmail: 'jan@x.pl' }));
    expect(hr.findOrgMemberByEmail).toHaveBeenCalledWith('u1', 'jan@x.pl');
    expect(hr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', { linkedUserId: 'u5' });
    expect(out).toContain('jan@x.pl');
  });

  it('unknown email answers member not found and changes nothing', async () => {
    const hr = { findOrgMemberByEmail: jest.fn().mockResolvedValue(null), updateEmployee: jest.fn() };
    const out = String(await createUpdateEmployeeTool(hr as any, 'u1', 'en').invoke({ id: 'e1', linkedUserEmail: 'nobody@x.pl' }));
    expect(out).toContain(t.memberNotFound);
    expect(hr.updateEmployee).not.toHaveBeenCalled();
  });

  it('null linkedUserEmail is ignored (models send null for unused fields)', async () => {
    const hr = { findOrgMemberByEmail: jest.fn(), updateEmployee: jest.fn().mockResolvedValue(employee) };
    await createUpdateEmployeeTool(hr as any, 'u1', 'en').invoke({ id: 'e1', phone: '123', linkedUserEmail: null });
    expect(hr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', { phone: '123' });
  });

  it('an empty string unlinks', async () => {
    const hr = { findOrgMemberByEmail: jest.fn(), updateEmployee: jest.fn().mockResolvedValue({ ...employee, linkedUserId: null }) };
    const out = String(await createUpdateEmployeeTool(hr as any, 'u1', 'en').invoke({ id: 'e1', linkedUserEmail: '' }));
    expect(hr.updateEmployee).toHaveBeenCalledWith('u1', 'e1', { linkedUserId: null });
    expect(out).toContain(t.unlinked);
  });

  it('a taken link answers the link-taken text', async () => {
    const hr = {
      findOrgMemberByEmail: jest.fn().mockResolvedValue({ userId: 'u5', email: 'jan@x.pl', name: null }),
      updateEmployee: jest.fn().mockRejectedValue(new HrLinkError('hr_link_taken')),
    };
    const out = String(await createUpdateEmployeeTool(hr as any, 'u1', 'en').invoke({ id: 'e1', linkedUserEmail: 'jan@x.pl' }));
    expect(out).toContain(t.linkTaken);
  });
});
