import { PayrollMonthService } from '../payroll-month.service';
import { PayrollService } from '../payroll.service';
import { buildHrAccess } from '../hr-access';
import { UpdateEmployeeSchema, UpdateContractSchema } from '../../../types/hr.types';
import { logger } from '../../../utils/logger';

jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const contract = {
  id: 'c1', employeeId: 'e1', type: 'employment', status: 'active', baseSalaryGross: 8000, costDeductionRate: null,
  pit2Filed: true, startDate: new Date(Date.UTC(2026, 0, 1)), endDate: null,
  employee: { id: 'e1', firstName: 'Anna', lastName: 'Nowak', userId: 'u1', organizationId: 'o1' },
};

describe('clearing optional fields from the web', () => {
  it('an employee update accepts null for optional text fields', () => {
    const r = UpdateEmployeeSchema.safeParse({ phone: null, street: null, bankAccount: null, hiredAt: null });
    expect(r.success).toBe(true);
    expect(r.success && r.data).toMatchObject({ phone: null, street: null, bankAccount: null, hiredAt: null });
  });

  it('an employee update clears the birth and leave dates too (null, never 1970)', () => {
    const r = UpdateEmployeeSchema.safeParse({ dateOfBirth: null, firedAt: null });
    expect(r.success).toBe(true);
    expect(r.success && r.data).toMatchObject({ dateOfBirth: null, firedAt: null });
  });

  it('a contract update accepts endDate null (and does not turn it into 1970)', () => {
    const r = UpdateContractSchema.safeParse({ endDate: null, notes: null });
    expect(r.success && r.data).toMatchObject({ endDate: null, notes: null });
  });
});

describe('payroll logs carry no amounts', () => {
  it('calculatePayroll logs ids and period only', async () => {
    const prisma: any = {
      employmentContract: { findFirst: jest.fn().mockResolvedValue(contract) },
      payrollRecord: { aggregate: jest.fn().mockResolvedValue({ _sum: {} }), findMany: jest.fn().mockResolvedValue([]) },
    };
    await new PayrollService(prisma).calculatePayroll(admin, 'c1', '2026-12', 1234, 56).catch(() => undefined);
    const meta = (logger.info as jest.Mock).mock.calls.find((c) => c[0] === 'PayrollService.calculatePayroll')[1];
    expect(meta).not.toHaveProperty('bonuses');
    expect(meta).not.toHaveProperty('deductions');
  });
});

describe('batch save re-checks wFirma inside the transaction', () => {
  it('a wFirma record that appeared after the pre-check aborts the save', async () => {
    const tx = {
      payrollRecord: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue({ id: 'w1' }) },
    };
    const prisma: any = {
      employmentContract: { findFirst: jest.fn().mockResolvedValue(contract) },
      payrollRecord: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null), aggregate: jest.fn().mockResolvedValue({ _sum: {} }) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    await expect(new PayrollMonthService(prisma, new PayrollService(prisma)).saveBatch(admin, '2026-12', [{ contractId: 'c1' }]))
      .rejects.toMatchObject({ code: 'hr_wfirma_record' });
    expect(tx.payrollRecord.findFirst.mock.calls[0][0].where).toMatchObject({ period: '2026-12', source: 'wfirma' });
    expect(tx.payrollRecord.create).not.toHaveBeenCalled();
  });
});
