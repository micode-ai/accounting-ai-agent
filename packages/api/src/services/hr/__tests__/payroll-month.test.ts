import { Prisma } from '@prisma/client';
import { PayrollMonthService, PayrollMonthError } from '../payroll-month.service';
import { PayrollService } from '../payroll.service';
import { buildHrAccess } from '../hr-access';

jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });
const owner = { userId: 'u1', organizationId: 'o1' };

const contract = (o: Record<string, unknown> = {}) => ({
  id: 'c1', employeeId: 'e1', type: 'employment', status: 'active', baseSalaryGross: 8000, costDeductionRate: null,
  pit2Filed: true, startDate: new Date(Date.UTC(2026, 0, 1)), endDate: null,
  employee: { id: 'e1', firstName: 'Anna', lastName: 'Nowak', ...owner }, ...o,
});

function makePrisma(contracts: unknown[], payrolls: unknown[] = []) {
  const tx = { payrollRecord: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue(null) } };
  const prisma: any = {
    employmentContract: {
      findMany: jest.fn().mockResolvedValue(contracts),
      findFirst: jest.fn(({ where }: any) => Promise.resolve((contracts as any[]).find((c) => c.id === where.id) ?? null)),
    },
    payrollRecord: {
      findMany: jest.fn().mockResolvedValue(payrolls),
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({ _sum: {} }),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown, _o?: unknown) => fn(tx)),
  };
  return { prisma, tx };
}
const svc = (prisma: any) => new PayrollMonthService(prisma, new PayrollService(prisma));

describe('calculate month — preview', () => {
  it('asks for active employment, mandate and board contracts overlapping the month in the org scope', async () => {
    const { prisma } = makePrisma([contract()]);
    const res = await svc(prisma).preview(admin, '2026-12');
    const where = prisma.employmentContract.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      employee: admin.aggregateWhere, status: 'active',
      type: { in: ['employment', 'mandate_contract', 'board_resolution'] },
      startDate: { lte: new Date(Date.UTC(2026, 11, 31)) },
      OR: [{ endDate: null }, { endDate: { gte: new Date(Date.UTC(2026, 11, 1)) } }],
    });
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toMatchObject({ contractId: 'c1', employeeId: 'e1', employeeName: 'Anna Nowak', contractType: 'employment' });
    expect(res.rows[0].calculation.gross).toBe(8000);
  });

  it('lists an employee with a wFirma record that month as skipped wfirma_record', async () => {
    const { prisma } = makePrisma([contract()], [{ employeeId: 'e1', contractId: 'cx', source: 'wfirma' }]);
    const res = await svc(prisma).preview(admin, '2026-12');
    expect(res.rows).toHaveLength(0);
    expect(res.skipped).toEqual([{ employeeId: 'e1', employeeName: 'Anna Nowak', contractId: 'c1', reason: 'wfirma_record' }]);
  });

  it('lists a contract already saved for the month as skipped already_saved', async () => {
    const { prisma } = makePrisma([contract()], [{ employeeId: 'e1', contractId: 'c1', source: 'calculated' }]);
    const res = await svc(prisma).preview(admin, '2026-12');
    expect(res.skipped).toEqual([{ employeeId: 'e1', employeeName: 'Anna Nowak', contractId: 'c1', reason: 'already_saved' }]);
  });

  it('is refused for a member', async () => {
    const { prisma } = makePrisma([]);
    await expect(svc(prisma).preview(member, '2026-12')).rejects.toMatchObject({ code: 'hr_admin_only' });
  });
});

describe('calculate month — batch save', () => {
  it('writes every row in one transaction', async () => {
    const { prisma, tx } = makePrisma([contract(), contract({ id: 'c2', employeeId: 'e2', type: 'board_resolution',
      employee: { id: 'e2', firstName: 'Jan', lastName: 'Kowalski', ...owner } })]);
    await expect(svc(prisma).saveBatch(admin, '2026-12', [{ contractId: 'c1', bonuses: 500 }, { contractId: 'c2' }]))
      .resolves.toEqual({ saved: 2 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.payrollRecord.create).toHaveBeenCalledTimes(2);
    expect(tx.payrollRecord.create.mock.calls[0][0].data).toMatchObject({ contractId: 'c1', period: '2026-12', bonuses: 500, grossAmount: 8500 });
  });

  it('aborts on a unique violation with already_saved', async () => {
    const { prisma, tx } = makePrisma([contract()]);
    tx.payrollRecord.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }));
    await expect(svc(prisma).saveBatch(admin, '2026-12', [{ contractId: 'c1' }])).rejects.toMatchObject({ code: 'already_saved' });
  });

  it('refuses the whole batch when one employee has a wFirma record', async () => {
    const { prisma, tx } = makePrisma([contract()], [{ employeeId: 'e1', contractId: 'cx', source: 'wfirma' }]);
    await expect(svc(prisma).saveBatch(admin, '2026-12', [{ contractId: 'c1' }])).rejects.toMatchObject({ code: 'hr_wfirma_record' });
    expect(tx.payrollRecord.create).not.toHaveBeenCalled();
  });

  it('refuses a contract already saved for the month before writing', async () => {
    const { prisma, tx } = makePrisma([contract()], [{ employeeId: 'e1', contractId: 'c1', source: 'calculated' }]);
    await expect(svc(prisma).saveBatch(admin, '2026-12', [{ contractId: 'c1' }])).rejects.toMatchObject({ code: 'already_saved' });
    expect(tx.payrollRecord.create).not.toHaveBeenCalled();
  });

  it('a contract outside the scope is hr_contract_not_found', async () => {
    const { prisma } = makePrisma([]);
    await expect(svc(prisma).saveBatch(admin, '2026-12', [{ contractId: 'c9' }])).rejects.toBeInstanceOf(PayrollMonthError);
    await expect(svc(prisma).saveBatch(admin, '2026-12', [{ contractId: 'c9' }])).rejects.toMatchObject({ code: 'hr_contract_not_found' });
  });

  it('is refused for a member', async () => {
    const { prisma } = makePrisma([contract()]);
    await expect(svc(prisma).saveBatch(member, '2026-12', [{ contractId: 'c1' }])).rejects.toMatchObject({ code: 'hr_admin_only' });
  });
});
