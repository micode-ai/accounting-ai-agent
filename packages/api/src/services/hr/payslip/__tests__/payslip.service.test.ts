import { PayslipService } from '../payslip.service';
import { buildHrAccess, HrAdminOnlyError } from '../../hr-access';
import { renderPayslips } from '../render';
import { buildPayslipView } from '../view';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../render', () => ({ renderPayslips: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.3')) }));
jest.mock('../view', () => {
  const actual = jest.requireActual('../view');
  return { ...actual, buildPayslipView: jest.fn(actual.buildPayslipView) };
});

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });
const ID = '0b9f2c1e-7777-4777-8777-777777777777';

function record(id: string, firstName: string, lastName: string, o: { deletedAt?: Date | null; linkedUserId?: string | null } = {}) {
  return {
    id, period: '2026-11', source: 'calculated', externalList: '',
    grossAmount: 5000, bonuses: 0, deductions: 0, zusEmerytalne: 488, zusRentowe: 75, zusChorobowe: 122.5, zusZdrowotne: 388.31,
    zusEmerytalneEmployer: 488, zusRentoweEmployer: 325, zusWypadkowe: 83.5, zusFP: 122.5, zusFGSP: 5,
    zusEmployeeTotal: null, zusEmployerTotal: null, taxBase: 4064, incomeTax: 300, netAmount: 3626.19, totalEmployerCost: 6024,
    paidAmount: null, remainingAmount: null, paidAt: null,
    employee: { id: `e-${id}`, firstName, lastName, userId: 'u1', organizationId: 'o1', linkedUserId: o.linkedUserId ?? null, deletedAt: o.deletedAt ?? null, pesel: '90010112345' },
    contract: { type: 'employment' },
  };
}

function makePrisma(seed: { one?: unknown; many?: unknown[] } = {}) {
  return {
    payrollRecord: {
      findFirst: jest.fn().mockResolvedValue(seed.one === undefined ? record(ID, 'Anna', 'Testowa') : seed.one),
      findMany: jest.fn().mockResolvedValue(seed.many ?? []),
    },
    organization: { findUnique: jest.fn().mockResolvedValue({ name: 'Firma Testowa', nip: '5260250274' }), update: jest.fn() },
    user: { findUnique: jest.fn() },
    kSeFConfig: { findUnique: jest.fn() },
  };
}
const svcOf = (p: ReturnType<typeof makePrisma>) => new PayslipService(p as never, () => new Date(2026, 11, 14));
const viewOpts = (call = 0) => (buildPayslipView as jest.Mock).mock.calls[call][2];

beforeEach(() => jest.clearAllMocks());

describe('PayslipService downloads', () => {
  it("single loads the record within visibleHistoryWhere", async () => {
    const p = makePrisma();
    await svcOf(p).single(admin, ID);
    expect(p.payrollRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: ID, employee: admin.visibleHistoryWhere },
      include: { employee: true, contract: true },
    }));
  });

  it('member gets a colleague record as not found', async () => {
    await expect(svcOf(makePrisma({ one: null })).single(member, ID)).rejects.toMatchObject({ code: 'hr_payslip_not_found' });
  });

  it('deleted employee record still downloads for admin', async () => {
    const p = makePrisma({ one: record(ID, 'Anna', 'Testowa', { deletedAt: new Date(2026, 10, 1) }) });
    await expect(svcOf(p).single(admin, ID)).resolves.toMatchObject({ buffer: expect.any(Buffer) });
  });

  it('employer block only when caller can write', async () => {
    await svcOf(makePrisma()).single(admin, ID);
    expect(viewOpts(0)).toMatchObject({ includeEmployerCost: true, generatedAt: new Date(2026, 11, 14) });
    await svcOf(makePrisma({ one: record(ID, 'Anna', 'Testowa', { linkedUserId: 'u2' }) })).single(member, ID);
    expect(viewOpts(1)).toMatchObject({ includeEmployerCost: false });
  });

  it('file name has period and short id only', async () => {
    await expect(svcOf(makePrisma()).single(admin, ID)).resolves.toMatchObject({ fileName: 'pasek-2026-11-0b9f2c1e.pdf' });
  });

  it('month is admin only', async () => {
    await expect(svcOf(makePrisma()).month(member, '2026-11')).rejects.toBeInstanceOf(HrAdminOnlyError);
  });

  it('month sorts by last then first name and includes deleted', async () => {
    const p = makePrisma({ many: [
      record('a', 'Anna', 'Zielińska'), record('b', 'Piotr', 'Adamski'), record('c', 'Jan', 'Adamski', { deletedAt: new Date(2026, 10, 1) }),
    ] });
    const out = await svcOf(p).month(admin, '2026-11');
    expect(p.payrollRecord.findMany.mock.calls[0][0].where).toEqual({ period: '2026-11', employee: admin.historyWhere });
    const names = (buildPayslipView as jest.Mock).mock.calls.map((c) => `${c[0].employee.lastName} ${c[0].employee.firstName}`);
    expect(names).toEqual(['Adamski Jan', 'Adamski Piotr', 'Zielińska Anna']);
    expect((renderPayslips as jest.Mock).mock.calls[0][0]).toHaveLength(3);
    expect(out.fileName).toBe('paski-2026-11.pdf');
  });

  it('empty month', async () => {
    await expect(svcOf(makePrisma({ many: [] })).month(admin, '2026-11')).rejects.toMatchObject({ code: 'hr_payslips_empty' });
  });

  it('employer comes from the record owner', async () => {
    const svc = svcOf(makePrisma());
    const spy = jest.spyOn(svc, 'employerFor');
    await svc.single(admin, ID);
    expect(spy).toHaveBeenCalledWith({ organizationId: 'o1', userId: 'u1' });
  });

  it('month reads the employer once per owner', async () => {
    const p = makePrisma({ many: [record('a', 'Anna', 'Zielińska'), record('b', 'Piotr', 'Adamski'), record('c', 'Jan', 'Adamski')] });
    await svcOf(p).month(admin, '2026-11');
    expect(p.organization.findUnique).toHaveBeenCalledTimes(1);
  });
});
