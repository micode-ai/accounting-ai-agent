import { HrChecksService } from '../hr-checks.service';
import { buildHrAccess } from '../../hr-access';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });
const personal = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });
const TODAY = new Date(2026, 11, 11);
const E = '6f1c2b1e-1111-4111-8111-111111111111';

const employee = { id: 'e1', firstName: 'Anna', lastName: 'Testowa', deletedAt: null };
const contract = { id: 'c1', employeeId: 'e1', type: 'employment', status: 'active', startDate: new Date(2026, 0, 1), endDate: null, costDeductionRate: null, pit2Filed: true, updatedAt: new Date(2025, 11, 1) };
const unpaidRow = (id: string) => ({
  id, employeeId: 'e1', contractId: 'c1', period: '2026-11', source: 'calculated', externalList: '', grossAmount: 5000, bonuses: 0,
  netAmount: 3600, incomeTax: 300, zusEmployeeTotal: null, zusEmployerTotal: null, taxBase: 4000, paidAt: null, createdAt: new Date(2026, 10, 30),
});
const heldImport = { id: 'i1', kind: 'payroll', status: 'needs_confirmation', createdAt: new Date(2026, 11, 1), periods: ['2026-11'], summary: { held: 1 }, changes: null };

function makePrisma(seed: { states?: unknown[]; rows?: unknown[]; employees?: unknown[] } = {}) {
  return {
    employee: { findMany: jest.fn().mockResolvedValue(seed.employees ?? [employee]), findFirst: jest.fn().mockResolvedValue(null) },
    employmentContract: { findMany: jest.fn().mockResolvedValue([contract]) },
    payrollRecord: { findMany: jest.fn().mockResolvedValue(seed.rows ?? [unpaidRow('p1')]) },
    absence: { findMany: jest.fn().mockResolvedValue([]) },
    hrImport: { findMany: jest.fn().mockResolvedValue([heldImport]) },
    hrCheckState: {
      findMany: jest.fn().mockResolvedValue(seed.states ?? []),
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
}
const svcOf = (p: ReturnType<typeof makePrisma>) => new HrChecksService(p as never, () => TODAY);

describe('HrChecksService', () => {
  it('member gets hr_admin_only', async () => {
    const svc = svcOf(makePrisma());
    for (const call of [
      () => svc.list(member), () => svc.dismiss(member, 'unpaid:' + E), () => svc.undismiss(member, 'unpaid:' + E),
      () => svc.mute(member, E), () => svc.unmute(member, E), () => svc.pendingNotifications(member), () => svc.markNotified(member, []),
    ]) await expect(call()).rejects.toMatchObject({ code: 'hr_admin_only' });
  });

  it('scopes org admin to organization records only', async () => {
    const p = makePrisma();
    await svcOf(p).list(admin);
    expect(p.employee.findMany.mock.calls[0][0].where).toEqual(admin.historyWhere);
    expect(p.employee.findMany.mock.calls[0][0].select).not.toHaveProperty('pesel');
    expect(p.hrImport.findMany.mock.calls[0][0].where).toMatchObject({ organizationId: 'o1' });
    expect(p.hrCheckState.findMany.mock.calls[0][0].where).toEqual({ scopeType: 'organization', scopeId: 'o1' });
  });

  it('jdg uses user scope', async () => {
    const p = makePrisma();
    await svcOf(p).list(personal);
    expect(p.hrImport.findMany.mock.calls[0][0].where).toMatchObject({ userId: 'u1', organizationId: null });
    expect(p.hrCheckState.findMany.mock.calls[0][0].where).toEqual({ scopeType: 'user', scopeId: 'u1' });
  });

  it('dismissed items are hidden and counts follow', async () => {
    const all = await svcOf(makePrisma()).list(admin);
    expect(all.items.map((i) => i.key).sort()).toEqual(['unknown_person:i1', 'unpaid:p1']);
    expect(all.counts).toEqual({ urgent: 1, normal: 1 });
    const res = await svcOf(makePrisma({ states: [{ itemKey: 'unpaid:p1', dismissedAt: new Date(), notifiedAt: null }] })).list(admin);
    expect(res.items.map((i) => i.key)).toEqual(['unknown_person:i1']);
    expect(res.counts).toEqual({ urgent: 0, normal: 1 });
  });

  it('mute rows feed the detector and list muted employees', async () => {
    const res = await svcOf(makePrisma({ states: [{ itemKey: 'mute:reconciliation:e1', dismissedAt: new Date(), notifiedAt: null }] })).list(admin);
    expect(res.muted).toEqual([{ employeeId: 'e1', name: 'Anna Testowa' }]);
  });

  it('dismiss and undismiss write the state row', async () => {
    const p = makePrisma();
    await svcOf(p).dismiss(admin, 'unpaid:' + E);
    expect(p.hrCheckState.upsert.mock.calls[0][0]).toMatchObject({
      where: { scopeType_scopeId_itemKey: { scopeType: 'organization', scopeId: 'o1', itemKey: 'unpaid:' + E } },
      create: { dismissedAt: TODAY, dismissedBy: 'u1' }, update: { dismissedAt: TODAY, dismissedBy: 'u1' },
    });
    await svcOf(p).undismiss(admin, 'unpaid:' + E);
    expect(p.hrCheckState.updateMany.mock.calls[0][0]).toEqual({
      where: { scopeType: 'organization', scopeId: 'o1', itemKey: 'unpaid:' + E }, data: { dismissedAt: null, dismissedBy: null },
    });
  });

  it('invalid key is rejected', async () => {
    await expect(svcOf(makePrisma()).dismiss(admin, 'unpaid:../x')).rejects.toMatchObject({ code: 'hr_check_invalid_key' });
    await expect(svcOf(makePrisma()).dismiss(admin, 'mute:reconciliation:' + E)).rejects.toMatchObject({ code: 'hr_check_invalid_key' });
  });

  it('mute unknown employee is 404', async () => {
    await expect(svcOf(makePrisma()).mute(admin, E)).rejects.toMatchObject({ code: 'hr_employee_not_found' });
  });

  it('mute writes the mute row for a visible employee', async () => {
    const p = makePrisma();
    p.employee.findFirst.mockResolvedValue({ id: E });
    await svcOf(p).mute(admin, E);
    expect(p.employee.findFirst.mock.calls[0][0].where).toEqual({ AND: [admin.historyWhere, { id: E }] });
    expect(p.hrCheckState.upsert.mock.calls[0][0].where.scopeType_scopeId_itemKey.itemKey).toBe('mute:reconciliation:' + E);
    await svcOf(p).unmute(admin, E);
    expect(p.hrCheckState.deleteMany.mock.calls[0][0].where).toEqual({ scopeType: 'organization', scopeId: 'o1', itemKey: 'mute:reconciliation:' + E });
  });

  it('pendingNotifications', async () => {
    const p = makePrisma({ rows: [unpaidRow('p1'), unpaidRow('p2')], states: [{ itemKey: 'unpaid:p2', dismissedAt: null, notifiedAt: new Date() }] });
    const items = await svcOf(p).pendingNotifications(admin);
    expect(items.map((i) => i.key)).toEqual(['unpaid:p1']);
  });

  it('markNotified sets notifiedAt per key', async () => {
    const p = makePrisma();
    await svcOf(p).markNotified(admin, ['unpaid:p1']);
    expect(p.hrCheckState.upsert.mock.calls[0][0]).toMatchObject({ create: { itemKey: 'unpaid:p1', notifiedAt: TODAY }, update: { notifiedAt: TODAY } });
  });
});
