import { PayslipService } from '../payslip.service';
import { buildHrAccess } from '../../hr-access';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../render', () => ({ renderPayslips: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.3')) }));

const personalMode = buildHrAccess('u1', { type: 'user', id: 'u1' } as never);
const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });

describe('visibleHistoryWhere: every card the caller can see, former ones included', () => {
  it('personal mode: own personal cards', () => {
    expect(personalMode.visibleHistoryWhere).toEqual({ userId: 'u1', organizationId: null });
  });

  it('org admin: the organization and their own personal cards', () => {
    expect(admin.visibleHistoryWhere).toEqual({ OR: [{ organizationId: 'o1' }, { userId: 'u1', organizationId: null }] });
  });

  it('member: the card linked to them and their own personal cards', () => {
    expect(member.visibleHistoryWhere).toEqual({
      OR: [{ organizationId: 'o1', linkedUserId: 'u2' }, { userId: 'u2', organizationId: null }],
    });
  });

  it('has no deletedAt filter', () => {
    for (const a of [personalMode, admin, member]) expect(JSON.stringify(a.visibleHistoryWhere)).not.toContain('deletedAt');
  });
});

describe('PayslipService.single scope', () => {
  const record = {
    id: 'r1', period: '2026-11', source: 'calculated', externalList: '',
    grossAmount: 5000, bonuses: 0, deductions: 0, zusEmerytalne: 0, zusRentowe: 0, zusChorobowe: 0, zusZdrowotne: 0,
    zusEmerytalneEmployer: 0, zusRentoweEmployer: 0, zusWypadkowe: 0, zusFP: 0, zusFGSP: 0,
    zusEmployeeTotal: null, zusEmployerTotal: null, taxBase: 0, incomeTax: 0, netAmount: 0, totalEmployerCost: 0,
    paidAmount: null, remainingAmount: null, paidAt: null,
    employee: { id: 'e1', firstName: 'A', lastName: 'B', userId: 'u1', organizationId: null, linkedUserId: null, deletedAt: null, pesel: null },
    contract: { type: 'employment' },
  };
  const prismaOf = () => ({
    payrollRecord: { findFirst: jest.fn().mockResolvedValue(record), findMany: jest.fn().mockResolvedValue([]) },
    organization: { findUnique: jest.fn().mockResolvedValue({ name: 'X', nip: null }) },
    user: { findUnique: jest.fn().mockResolvedValue({ firstName: 'A', lastName: 'B', email: 'a@example.test' }) },
    kSeFConfig: { findUnique: jest.fn().mockResolvedValue(null) },
  });

  it("single() queries within visibleHistoryWhere (the scope that holds an admin's personal cards)", async () => {
    const p = prismaOf();
    await new PayslipService(p as never).single(admin, 'r1');
    expect(p.payrollRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'r1', employee: admin.visibleHistoryWhere },
    }));
  });

  it('the month bundle keeps historyWhere (org only for an admin)', async () => {
    const p = prismaOf();
    p.payrollRecord.findMany.mockResolvedValue([record]);
    await new PayslipService(p as never).month(admin, '2026-11');
    expect(p.payrollRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { period: '2026-11', employee: admin.historyWhere },
    }));
  });
});
