import { PrismaClient, Prisma } from '@prisma/client';
import { logger } from '../../utils/logger';
import type { CreateContractData, UpdateContractData, ContractFilters } from '../../types/hr.types';
import { HrAdminOnlyError, HrWfirmaRecordError, type HrAccess } from './hr-access';

/** Fields an admin may still change on a contract imported from wFirma. */
const WFIRMA_EDITABLE = new Set(['pit2Filed', 'notes']);

export class ContractService {
  constructor(private readonly prisma: PrismaClient) {}

  async getContracts(access: HrAccess, filters?: Partial<ContractFilters>) {
    logger.info('ContractService.getContracts', { userId: access.userId, filters });

    const {
      employeeId,
      type,
      status,
      activeOnly = false,
      limit = 20,
      offset = 0,
      sortBy = 'startDate',
      sortOrder = 'desc',
    } = filters ?? {};

    const where: Prisma.EmploymentContractWhereInput = {
      employee: access.employeeWhere,
    };

    if (employeeId) where.employeeId = employeeId;
    if (type) where.type = type;
    if (status) where.status = status;
    if (activeOnly) where.status = 'active';

    const [data, total] = await Promise.all([
      this.prisma.employmentContract.findMany({
        where,
        include: { employee: true },
        orderBy: { [sortBy]: sortOrder },
        skip: offset,
        take: limit,
      }),
      this.prisma.employmentContract.count({ where }),
    ]);

    return { data, total, limit, offset };
  }

  async getContractById(access: HrAccess, id: string) {
    logger.info('ContractService.getContractById', { userId: access.userId, id });

    const contract = await this.prisma.employmentContract.findFirst({
      where: { id, employee: access.employeeWhere },
      include: { employee: true },
    });

    return contract ?? null;
  }

  async createContract(access: HrAccess, data: CreateContractData) {
    logger.info('ContractService.createContract', { userId: access.userId, employeeId: data.employeeId, type: data.type });

    const employee = await this.prisma.employee.findFirst({
      where: { id: data.employeeId, ...access.employeeWhere },
    });

    if (!employee) {
      throw new Error(`Employee ${data.employeeId} not found or does not belong to user`);
    }
    if (!access.canWrite(employee)) throw new HrAdminOnlyError();

    return this.prisma.employmentContract.create({
      data: {
        employeeId: data.employeeId,
        type: data.type,
        status: data.status ?? 'draft',
        position: data.position,
        department: data.department,
        startDate: data.startDate,
        endDate: data.endDate,
        baseSalaryGross: data.baseSalaryGross,
        workHoursPerWeek: data.workHoursPerWeek,
        costDeductionRate: data.costDeductionRate,
        pit2Filed: data.pit2Filed ?? true,
        notes: data.notes,
      },
      include: { employee: true },
    });
  }

  async updateContract(access: HrAccess, id: string, data: UpdateContractData) {
    logger.info('ContractService.updateContract', { userId: access.userId, id });

    const existing = await this.prisma.employmentContract.findFirst({
      where: { id, employee: access.employeeWhere },
      include: { employee: { select: { userId: true, organizationId: true } } },
    });
    if (!existing) return null;
    if (!access.canWrite(existing.employee)) throw new HrAdminOnlyError();
    if (existing.source === 'wfirma' && Object.keys(data).some((k) => !WFIRMA_EDITABLE.has(k))) {
      throw new HrWfirmaRecordError();
    }

    // A contract never moves to another employee (the target could belong to another account)
    const fields = { ...data };
    delete fields.employeeId;
    return this.prisma.employmentContract.update({
      where: { id },
      data: fields,
      include: { employee: true },
    });
  }

  async terminateContract(access: HrAccess, id: string, endDate: Date) {
    logger.info('ContractService.terminateContract', { userId: access.userId, id, endDate });

    const existing = await this.prisma.employmentContract.findFirst({
      where: { id, employee: access.employeeWhere },
      include: { employee: { select: { userId: true, organizationId: true } } },
    });
    if (!existing) return null;
    if (!access.canWrite(existing.employee)) throw new HrAdminOnlyError();
    if (existing.source === 'wfirma') throw new HrWfirmaRecordError();

    return this.prisma.employmentContract.update({
      where: { id },
      data: { status: 'terminated', endDate },
      include: { employee: true },
    });
  }
}
