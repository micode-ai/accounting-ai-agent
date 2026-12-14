import { createListHrChecksTool } from '../tools/hr-checks.tools';
import { HrAdminOnlyError } from '../../hr/hr-access';

describe('list_hr_checks tool', () => {
  it('list_hr_checks returns text', async () => {
    const hr = { listHrChecks: jest.fn().mockResolvedValue({ items: [], counts: { urgent: 0, normal: 0 }, muted: [] }) } as any;
    const t = createListHrChecksTool(hr, 'u1', 'en');
    expect(t.name).toBe('list_hr_checks');
    expect(typeof (await t.invoke({}))).toBe('string');
    expect(hr.listHrChecks).toHaveBeenCalledWith('u1');
  });

  it('a member gets the localized admin-only text', async () => {
    const hr = { listHrChecks: jest.fn().mockRejectedValue(new HrAdminOnlyError()) } as any;
    const out = await createListHrChecksTool(hr, 'u1', 'en').invoke({});
    expect(out.toLowerCase()).toContain('admin');
  });
});
