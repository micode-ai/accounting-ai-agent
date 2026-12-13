import { ContractService } from '../contract.service';
import { AbsenceService } from '../absence.service';

const own = { employee: { userId: 'u1', deletedAt: null } };

describe('updates cannot move records to another employee', () => {
  it('updateContract drops employeeId', async () => {
    const prisma = {
      employmentContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'c1' }),
        update: jest.fn().mockResolvedValue({ id: 'c1' }),
      },
    } as any;
    await new ContractService(prisma).updateContract('u1', 'c1', { employeeId: 'foreign', baseSalaryGross: 9000 } as any);
    expect(prisma.employmentContract.findFirst).toHaveBeenCalledWith({ where: { id: 'c1', employee: own.employee } });
    expect(prisma.employmentContract.update.mock.calls[0][0].data).toEqual({ baseSalaryGross: 9000 });
  });

  it('updateAbsence drops employeeId', async () => {
    const prisma = {
      absence: {
        findFirst: jest.fn().mockResolvedValue({ id: 'a1' }),
        update: jest.fn().mockResolvedValue({ id: 'a1' }),
      },
    } as any;
    await new AbsenceService(prisma).updateAbsence('u1', 'a1', { employeeId: 'foreign', approved: true } as any);
    expect(prisma.absence.update.mock.calls[0][0].data).toEqual({ approved: true });
  });
});
