import { ContractService } from '../contract.service';
import { AbsenceService } from '../absence.service';
import { buildHrAccess } from '../hr-access';

const personal = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });


describe('updates cannot move records to another employee', () => {
  it('updateContract drops employeeId', async () => {
    const prisma = {
      employmentContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'c1', employee: { userId: 'u1', organizationId: null } }),
        update: jest.fn().mockResolvedValue({ id: 'c1' }),
      },
    } as any;
    await new ContractService(prisma).updateContract(personal, 'c1', { employeeId: 'foreign', baseSalaryGross: 9000 } as any);
    expect(prisma.employmentContract.findFirst).toHaveBeenCalledWith({ where: { id: 'c1', employee: personal.employeeWhere }, include: { employee: { select: { userId: true, organizationId: true } } } });
    expect(prisma.employmentContract.update.mock.calls[0][0].data).toEqual({ baseSalaryGross: 9000 });
  });

  it('updateAbsence drops employeeId', async () => {
    const prisma = {
      absence: {
        findFirst: jest.fn().mockResolvedValue({ id: 'a1', employee: { userId: 'u1', organizationId: null } }),
        update: jest.fn().mockResolvedValue({ id: 'a1' }),
      },
    } as any;
    await new AbsenceService(prisma).updateAbsence(personal, 'a1', { employeeId: 'foreign', approved: true } as any);
    expect(prisma.absence.update.mock.calls[0][0].data).toEqual({ approved: true });
  });
});
