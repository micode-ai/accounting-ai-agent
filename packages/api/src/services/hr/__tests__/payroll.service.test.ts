import { PayrollService } from '../payroll.service';
import { TAX_CONFIG_2026, TAX_CONFIG_2027 } from '../tax-config';
import {
  calculateEmploymentPayroll,
  calculateMandatePayroll,
  calculateWorkContractPayroll,
  calculateBoardResolutionPayroll,
  calculateDividendPayroll,
} from '../payroll-calculator';
import { buildHrAccess } from '../hr-access';

const personal = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });

// ---------------------------------------------------------------------------
// Prisma mock helpers
// ---------------------------------------------------------------------------

function makeContract(overrides: Record<string, unknown> = {}) {
  return {
    id: 'contract-1',
    employeeId: 'employee-1',
    type: 'employment',
    baseSalaryGross: 5000,
    costDeductionRate: null,
    employee: { id: 'employee-1', userId: 'u1', organizationId: null, deletedAt: null },
    ...overrides,
  };
}

function makePayrollRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pr-1',
    employee: { userId: 'u1', organizationId: null },
    employeeId: 'employee-1',
    contractId: 'contract-1',
    period: '2026-01',
    grossAmount: 5000,
    bonuses: 0,
    deductions: 0,
    zusEmerytalne: 488,
    zusRentowe: 75,
    zusChorobowe: 122.5,
    zusZdrowotne: 0,
    zusEmerytalneEmployer: 488,
    zusRentoweEmployer: 325,
    zusWypadkowe: 83.5,
    zusFP: 122.5,
    zusFGSP: 5,
    taxBase: 0,
    incomeTax: 0,
    netAmount: 0,
    totalEmployerCost: 0,
    paidAt: null,
    ...overrides,
  };
}

function makePrisma(contractData: unknown = null, payrollData: unknown = null) {
  return {
    employmentContract: {
      findFirst: jest.fn().mockResolvedValue(contractData),
    },
    payrollRecord: {
      create: jest.fn().mockResolvedValue({ ...makePayrollRecord(), id: 'new-pr' }),
      findMany: jest.fn().mockResolvedValue([makePayrollRecord()]),
      findFirst: jest.fn().mockResolvedValue(payrollData),
      count: jest.fn().mockResolvedValue(1),
      delete: jest.fn().mockResolvedValue(undefined),
      aggregate: jest.fn().mockResolvedValue({ _sum: { grossAmount: 0 } }),
    },
  } as unknown as import('@prisma/client').PrismaClient;
}

// ---------------------------------------------------------------------------
// calculatePayroll
// ---------------------------------------------------------------------------

describe('PayrollService.calculatePayroll', () => {
  it('employment uses the year-to-date tax base from earlier payrolls for the 32% bracket', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 15000 });
    const prisma = makePrisma(contract);
    (prisma.payrollRecord.aggregate as jest.Mock).mockImplementation(({ _sum }: { _sum: Record<string, boolean> }) =>
      Promise.resolve(_sum.taxBase ? { _sum: { taxBase: 110000 } } : { _sum: { grossAmount: 100000 } }));
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-09');

    expect(result).toEqual(calculateEmploymentPayroll(15000, TAX_CONFIG_2026, 100000, { ytdTaxBase: 110000, pit2: true }));
    expect(result.incomeTax).toBe(1762);
  });

  it('getYtd tax base counts a wfirma row without taxBase as gross minus employee ZUS total', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 15000 });
    const prisma = makePrisma(contract);
    (prisma.payrollRecord.aggregate as jest.Mock).mockImplementation(({ _sum }: { _sum: Record<string, boolean> }) =>
      Promise.resolve(_sum.taxBase ? { _sum: { taxBase: 1000 } } : { _sum: { grossAmount: 100000 } }));
    (prisma.payrollRecord.findMany as jest.Mock).mockResolvedValue([
      { grossAmount: 6924.18, zusEmployeeTotal: 623.18, taxBase: null },
    ]);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-09');

    expect(result).toEqual(calculateEmploymentPayroll(15000, TAX_CONFIG_2026, 100000, { ytdTaxBase: 7301, pit2: true }));
    const wfirmaQuery = (prisma.payrollRecord.findMany as jest.Mock).mock.calls[0][0];
    expect(wfirmaQuery.where.source).toBe('wfirma');
  });

  it('year-to-date sums count only the relevant contract types', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 5000 });
    const prisma = makePrisma(contract);
    const aggregate = prisma.payrollRecord.aggregate as jest.Mock;
    aggregate.mockImplementation(({ where }: { where: { contract: { type: { in: string[] } } } }) =>
      Promise.resolve(where.contract.type.in.includes('mandate_contract')
        ? { _sum: { grossAmount: 280000 } }
        : { _sum: { taxBase: 125000 } }));
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-12');

    expect(aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ employeeId: 'employee-1', contract: { type: { in: ['employment', 'mandate_contract'] } } }),
      _sum: { grossAmount: true },
    }));
    expect(aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ contract: { type: { in: ['employment'] } } }),
      _sum: { taxBase: true },
    }));
    expect(result).toEqual(calculateEmploymentPayroll(5000, TAX_CONFIG_2026, 280000, { ytdTaxBase: 125000, pit2: true }));
  });

  it('a contract without PIT-2 is calculated without the monthly reduction', async () => {
    const contract = makeContract({ type: 'board_resolution', baseSalaryGross: 10000, pit2Filed: false });
    const svc = new PayrollService(makePrisma(contract));

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-03');

    expect(result).toEqual(calculateBoardResolutionPayroll(10000, TAX_CONFIG_2026, { pit2: false }));
    expect(result.incomeTax).toBe(1170);
  });

  it('uses the tax configuration of the payroll period year', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 30000 });
    const prisma = makePrisma(contract);
    (prisma.payrollRecord.aggregate as jest.Mock).mockResolvedValue({ _sum: { grossAmount: 285000 } });
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2027-11');

    expect(result).toEqual(calculateEmploymentPayroll(30000, TAX_CONFIG_2027, 285000));
    expect(result).not.toEqual(calculateEmploymentPayroll(30000, TAX_CONFIG_2026, 285000));
  });

  it('throws when contract is not found', async () => {
    const prisma = makePrisma(null);
    const svc = new PayrollService(prisma);
    await expect(svc.calculatePayroll(personal, 'c1', '2026-01')).rejects.toThrow('Contract c1 not found');
  });

  it('delegates to calculateEmploymentPayroll for employment type', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 5000 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-01');
    const expected = calculateEmploymentPayroll(5000, TAX_CONFIG_2026, 0);

    expect(result).toEqual(expected);
    expect(result.gross).toBe(5000);
  });

  it('applies bonuses and deductions to gross', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 5000 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-01', 500, 200);
    const expected = calculateEmploymentPayroll(5300, TAX_CONFIG_2026, 0);

    expect(result).toEqual(expected);
    expect(result.gross).toBe(5300);
  });

  it('delegates to calculateMandatePayroll for mandate_contract type', async () => {
    const contract = makeContract({ type: 'mandate_contract', baseSalaryGross: 3000, costDeductionRate: 20 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-01');
    const expected = calculateMandatePayroll(3000, TAX_CONFIG_2026, 0.20);

    expect(result).toEqual(expected);
  });

  it('delegates to calculateWorkContractPayroll for work_contract type', async () => {
    const contract = makeContract({ type: 'work_contract', baseSalaryGross: 2000, costDeductionRate: 50 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-01');
    const expected = calculateWorkContractPayroll(2000, TAX_CONFIG_2026, 0.50);

    expect(result).toEqual(expected);
    expect(result.zusEmployee.emerytalne).toBe(0);
    expect(result.zusEmployee.rentowe).toBe(0);
  });

  it('delegates to calculateBoardResolutionPayroll for board_resolution type', async () => {
    const contract = makeContract({ type: 'board_resolution', baseSalaryGross: 10000 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-01');
    const expected = calculateBoardResolutionPayroll(10000, TAX_CONFIG_2026);

    expect(result).toEqual(expected);
    expect(result.zusEmployee.emerytalne).toBe(0);
    expect(result.zusEmployee.zdrowotne).toBeGreaterThan(0);
  });

  it('delegates to calculateDividendPayroll for dividend type', async () => {
    const contract = makeContract({ type: 'dividend', baseSalaryGross: 20000 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-01');
    const expected = calculateDividendPayroll(20000, TAX_CONFIG_2026);

    expect(result).toEqual(expected);
    expect(result.zusEmployee.total).toBe(0);
    expect(result.incomeTax).toBeCloseTo(20000 * 0.19, 1);
  });

  it('throws for unsupported contract type', async () => {
    const contract = makeContract({ type: 'unknown_type' as unknown });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    await expect(svc.calculatePayroll(personal, 'contract-1', '2026-01')).rejects.toThrow(
      'Unsupported contract type',
    );
  });

  it('uses ytd income from payroll records for employment ZUS cap', async () => {
    const contract = makeContract({ type: 'employment', baseSalaryGross: 5000 });
    const prisma = makePrisma(contract);

    // Simulate 280,000 PLN YTD income (near the 282,600 cap)
    (prisma.payrollRecord.aggregate as jest.Mock).mockResolvedValue({
      _sum: { grossAmount: 280000 },
    });

    const svc = new PayrollService(prisma);
    const result = await svc.calculatePayroll(personal, 'contract-1', '2026-03');
    const expected = calculateEmploymentPayroll(5000, TAX_CONFIG_2026, 280000);

    expect(result).toEqual(expected);
    // With 280k YTD out of 282,600 cap, only 2,600 is subject to emerytalne/rentowe
    expect(result.zusEmployee.emerytalne).toBeLessThan(calculateEmploymentPayroll(5000, TAX_CONFIG_2026, 0).zusEmployee.emerytalne);
  });
});

// ---------------------------------------------------------------------------
// savePayrollRecord
// ---------------------------------------------------------------------------

describe('PayrollService.savePayrollRecord', () => {
  it('refuses when a wfirma record exists for the employee and period', async () => {
    const prisma = makePrisma(makeContract(), { id: 'w1' });
    const svc = new PayrollService(prisma);
    await expect(svc.savePayrollRecord(personal, 'contract-1', '2026-12')).rejects.toMatchObject({ code: 'hr_wfirma_record' });
    expect((prisma.payrollRecord.findFirst as jest.Mock).mock.calls[0][0].where).toEqual({ employeeId: 'employee-1', period: '2026-12', source: 'wfirma' });
    expect(prisma.payrollRecord.create).not.toHaveBeenCalled();
  });

  it('throws when contract not found', async () => {
    const prisma = makePrisma(null);
    const svc = new PayrollService(prisma);
    await expect(svc.savePayrollRecord(personal, 'c1', '2026-01')).rejects.toThrow('Contract c1 not found');
  });

  it('creates a payroll record with calculated values', async () => {
    const contract = makeContract({ type: 'work_contract', baseSalaryGross: 3000, costDeductionRate: 20 });
    const prisma = makePrisma(contract);
    const svc = new PayrollService(prisma);

    const record = await svc.savePayrollRecord(personal, 'contract-1', '2026-01', 200, 0);

    expect(prisma.payrollRecord.create).toHaveBeenCalledTimes(1);
    const createArg = (prisma.payrollRecord.create as jest.Mock).mock.calls[0][0].data;

    expect(createArg.period).toBe('2026-01');
    expect(createArg.bonuses).toBe(200);
    expect(createArg.deductions).toBe(0);

    const calc = calculateWorkContractPayroll(3200, TAX_CONFIG_2026, 0.20);
    expect(createArg.grossAmount).toBe(calc.gross);
    expect(createArg.netAmount).toBe(calc.net);
    expect(createArg.incomeTax).toBe(calc.incomeTax);
    expect(record.id).toBe('new-pr');
  });
});

// ---------------------------------------------------------------------------
// getPayrollRecords
// ---------------------------------------------------------------------------

describe('PayrollService.getPayrollRecords', () => {
  it('returns paginated records', async () => {
    const prisma = makePrisma();
    const svc = new PayrollService(prisma);

    const result = await svc.getPayrollRecords(personal, { limit: 10, offset: 0 });

    expect(result.data).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(result.limit).toBe(10);
    expect(result.offset).toBe(0);
  });

  it('applies period range filter when both periodFrom and periodTo are set', async () => {
    const prisma = makePrisma();
    const svc = new PayrollService(prisma);

    await svc.getPayrollRecords(personal, { periodFrom: '2026-01', periodTo: '2026-06' });

    const whereArg = (prisma.payrollRecord.findMany as jest.Mock).mock.calls[0][0].where;
    expect(whereArg.period).toEqual({ gte: '2026-01', lte: '2026-06' });
  });

  it('applies exact period filter when only period is set', async () => {
    const prisma = makePrisma();
    const svc = new PayrollService(prisma);

    await svc.getPayrollRecords(personal, { period: '2026-03' });

    const whereArg = (prisma.payrollRecord.findMany as jest.Mock).mock.calls[0][0].where;
    expect(whereArg.period).toBe('2026-03');
  });

  it('filters by isPaid=true using paidAt not null', async () => {
    const prisma = makePrisma();
    const svc = new PayrollService(prisma);

    await svc.getPayrollRecords(personal, { isPaid: true });

    const whereArg = (prisma.payrollRecord.findMany as jest.Mock).mock.calls[0][0].where;
    expect(whereArg.paidAt).toEqual({ not: null });
  });
});

// ---------------------------------------------------------------------------
// deletePayrollRecord
// ---------------------------------------------------------------------------

describe('PayrollService.deletePayrollRecord', () => {
  it('returns null when record not found', async () => {
    const prisma = makePrisma(undefined, null);
    const svc = new PayrollService(prisma);

    const result = await svc.deletePayrollRecord(personal, 'pr-x');
    expect(result).toBeNull();
    expect(prisma.payrollRecord.delete).not.toHaveBeenCalled();
  });

  it('deletes the record and returns success', async () => {
    const prisma = makePrisma(undefined, makePayrollRecord());
    const svc = new PayrollService(prisma);

    const result = await svc.deletePayrollRecord(personal, 'pr-1');
    expect(prisma.payrollRecord.delete).toHaveBeenCalledWith({ where: { id: 'pr-1' } });
    expect(result).toEqual({ success: true, id: 'pr-1' });
  });
});

// ---------------------------------------------------------------------------
// markPayrollPaid
// ---------------------------------------------------------------------------

describe('PayrollService.markPayrollPaid', () => {
  function prismaWith(record: unknown) {
    return {
      payrollRecord: {
        findFirst: jest.fn().mockResolvedValue(record),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...makePayrollRecord(), ...data })),
      },
    } as unknown as import('@prisma/client').PrismaClient;
  }

  it('sets paidAt on a record of the user', async () => {
    const prisma = prismaWith(makePayrollRecord());
    const paidAt = new Date('2026-12-10T00:00:00Z');

    const result = await new PayrollService(prisma).markPayrollPaid(personal, 'pr-1', true, paidAt);

    expect(prisma.payrollRecord.findFirst).toHaveBeenCalledWith({ where: { id: 'pr-1', employee: { OR: [personal.historyWhere, personal.employeeWhere] } }, include: { employee: { select: { userId: true, organizationId: true } } } });
    expect(prisma.payrollRecord.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'pr-1' }, data: { paidAt } }));
    expect(result?.paidAt).toEqual(paidAt);
  });

  it('defaults paidAt to now and clears it when unmarked', async () => {
    const prisma = prismaWith(makePayrollRecord({ paidAt: new Date() }));
    const svc = new PayrollService(prisma);

    await svc.markPayrollPaid(personal, 'pr-1', true);
    expect((prisma.payrollRecord.update as jest.Mock).mock.calls[0][0].data.paidAt).toBeInstanceOf(Date);

    await svc.markPayrollPaid(personal, 'pr-1', false);
    expect((prisma.payrollRecord.update as jest.Mock).mock.calls[1][0].data).toEqual({ paidAt: null });
  });

  it('returns null for a record of another user', async () => {
    const prisma = prismaWith(null);
    await expect(new PayrollService(prisma).markPayrollPaid(personal, 'pr-x', true)).resolves.toBeNull();
    expect(prisma.payrollRecord.update).not.toHaveBeenCalled();
  });
});
