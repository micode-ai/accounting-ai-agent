import { ContractService } from '../contract.service';
import { PayrollService } from '../payroll.service';
import { buildHrAccess, HrWfirmaRecordError } from '../hr-access';

const admin = buildHrAccess('a1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const owner = { userId: 'a1', organizationId: 'o1' };

function makePrisma(contract: unknown, payroll: unknown) {
  return {
    employmentContract: {
      findFirst: jest.fn().mockResolvedValue(contract),
      update: jest.fn().mockResolvedValue({ id: 'c1' }),
    },
    payrollRecord: {
      findFirst: jest.fn().mockResolvedValue(payroll),
      update: jest.fn().mockResolvedValue({ id: 'p1' }),
      delete: jest.fn().mockResolvedValue(undefined),
    },
  } as any;
}

const wfirmaContract = { id: 'c1', source: 'wfirma', employee: owner };
const wfirmaPayroll = { id: 'p1', source: 'wfirma', employee: owner };

describe('records imported from wFirma are read-only', () => {
  it('deletePayrollRecord refuses a wfirma record', async () => {
    const prisma = makePrisma(null, wfirmaPayroll);
    await expect(new PayrollService(prisma).deletePayrollRecord(admin, 'p1')).rejects.toBeInstanceOf(HrWfirmaRecordError);
    expect(prisma.payrollRecord.delete).not.toHaveBeenCalled();
  });

  it('deletePayrollRecord still deletes a calculated record', async () => {
    const prisma = makePrisma(null, { ...wfirmaPayroll, source: 'calculated' });
    await expect(new PayrollService(prisma).deletePayrollRecord(admin, 'p1')).resolves.toEqual({ success: true, id: 'p1' });
  });

  it('markPayrollPaid works on a wfirma record', async () => {
    const prisma = makePrisma(null, wfirmaPayroll);
    await new PayrollService(prisma).markPayrollPaid(admin, 'p1', true);
    expect(prisma.payrollRecord.update).toHaveBeenCalled();
  });

  it('updateContract allows pit2Filed and notes on a wfirma contract', async () => {
    const prisma = makePrisma(wfirmaContract, null);
    await new ContractService(prisma).updateContract(admin, 'c1', { pit2Filed: true, notes: 'PIT-2 filed' } as any);
    expect(prisma.employmentContract.update.mock.calls[0][0].data).toEqual({ pit2Filed: true, notes: 'PIT-2 filed' });
  });

  it('updateContract refuses other fields on a wfirma contract', async () => {
    const prisma = makePrisma(wfirmaContract, null);
    await expect(new ContractService(prisma).updateContract(admin, 'c1', { baseSalaryGross: 9000 } as any)).rejects.toBeInstanceOf(HrWfirmaRecordError);
    expect(prisma.employmentContract.update).not.toHaveBeenCalled();
  });

  it('terminateContract refuses a wfirma contract', async () => {
    const prisma = makePrisma(wfirmaContract, null);
    await expect(new ContractService(prisma).terminateContract(admin, 'c1', new Date())).rejects.toBeInstanceOf(HrWfirmaRecordError);
  });

  it('a manual contract stays fully editable', async () => {
    const prisma = makePrisma({ ...wfirmaContract, source: 'manual' }, null);
    await new ContractService(prisma).updateContract(admin, 'c1', { baseSalaryGross: 9000 } as any);
    expect(prisma.employmentContract.update).toHaveBeenCalled();
  });
});
