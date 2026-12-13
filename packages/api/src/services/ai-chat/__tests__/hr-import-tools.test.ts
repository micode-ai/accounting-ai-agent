import { createListHrImportsTool, createConfirmHrImportTool } from '../tools/hr-import.tools';
import { HrAdminOnlyError } from '../../hr/hr-access';
import { emptySummary } from '../../hr/wfirma-import/planner';

const result = { importId: 'imp-1', kind: 'payroll', status: 'applied', summary: { ...emptySummary(), created: 1 }, pending: [] };

describe('HR import AI tools', () => {
  it('confirm_hr_import passes the payload and returns the formatted result', async () => {
    const hr = { confirmHrImport: jest.fn().mockResolvedValue(result) } as any;
    const t = createConfirmHrImportTool(hr, 'u1', 'en');
    const payload = { importId: '6f1c2b1e-1111-4111-8111-111111111111', assign: [{ index: 2, employeeId: '6f1c2b1e-2222-4111-8111-111111111111' }], skip: [3] };
    const out = await t.invoke(payload);
    expect(t.name).toBe('confirm_hr_import');
    expect(hr.confirmHrImport).toHaveBeenCalledWith('u1', payload.importId, { assign: payload.assign, create: undefined, skip: [3] });
    expect(out).toContain('Added: 1');
  });

  it('list_hr_imports returns the list text', async () => {
    const hr = { listHrImports: jest.fn().mockResolvedValue([]) } as any;
    const t = createListHrImportsTool(hr, 'u1', 'en');
    expect(t.name).toBe('list_hr_imports');
    expect(typeof (await t.invoke({}))).toBe('string');
  });

  it('a member gets the localized admin-only text', async () => {
    const hr = { listHrImports: jest.fn().mockRejectedValue(new HrAdminOnlyError()) } as any;
    const out = await createListHrImportsTool(hr, 'u1', 'en').invoke({});
    expect(out.toLowerCase()).toContain('admin');
  });
});
