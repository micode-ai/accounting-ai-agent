import { PrismaClient, Prisma } from '@prisma/client';
import { logger } from '../../utils/logger';
import type { CreateAbsenceData, UpdateAbsenceData, AbsenceFilters } from '../../types/hr.types';
import { HrAdminOnlyError, type HrAccess } from './hr-access';

export class AbsenceService {
  constructor(private readonly prisma: PrismaClient) {}

  async getAbsences(access: HrAccess, filters?: Partial<AbsenceFilters>) {
    logger.info('AbsenceService.getAbsences', { userId: access.userId, filters });

    const {
      employeeId,
      type,
      approved,
      startDateFrom,
      startDateTo,
      year,
      month,
      limit = 20,
      offset = 0,
      sortBy = 'startDate',
      sortOrder = 'desc',
    } = filters ?? {};

    const where: Prisma.AbsenceWhereInput = {
      employee: access.employeeWhere,
    };

    if (employeeId) where.employeeId = employeeId;
    if (type) where.type = type;
    if (approved !== undefined) where.approved = approved;

    if (startDateFrom || startDateTo) {
      where.startDate = {
        ...(startDateFrom ? { gte: startDateFrom } : {}),
        ...(startDateTo ? { lte: startDateTo } : {}),
      };
    }

    if (year) {
      if (month) {
        where.startDate = { gte: new Date(year, month - 1, 1), lt: new Date(year, month, 1) };
      } else {
        where.startDate = { gte: new Date(year, 0, 1), lt: new Date(year + 1, 0, 1) };
      }
    }

    const [data, total] = await Promise.all([
      this.prisma.absence.findMany({
        where,
        include: { employee: true },
        orderBy: { [sortBy]: sortOrder },
        skip: offset,
        take: limit,
      }),
      this.prisma.absence.count({ where }),
    ]);

    return { data, total, limit, offset };
  }

  async createAbsence(access: HrAccess, data: CreateAbsenceData) {
    logger.info('AbsenceService.createAbsence', { userId: access.userId, employeeId: data.employeeId, type: data.type });

    const employee = await this.prisma.employee.findFirst({
      where: { id: data.employeeId, ...access.employeeWhere },
    });

    if (!employee) {
      throw new Error(`Employee ${data.employeeId} not found or does not belong to user`);
    }
    if (!access.canWrite(employee)) throw new HrAdminOnlyError();

    return this.prisma.absence.create({
      data: {
        employeeId: data.employeeId,
        type: data.type,
        startDate: data.startDate,
        endDate: data.endDate,
        businessDays: data.businessDays,
        notes: data.notes,
        approved: data.approved ?? false,
      },
      include: { employee: true },
    });
  }

  async updateAbsence(access: HrAccess, id: string, data: UpdateAbsenceData) {
    logger.info('AbsenceService.updateAbsence', { userId: access.userId, id });

    const existing = await this.prisma.absence.findFirst({
      where: { id, employee: access.employeeWhere },
      include: { employee: { select: { userId: true, organizationId: true } } },
    });
    if (!existing) return null;
    if (!access.canWrite(existing.employee)) throw new HrAdminOnlyError();

    // An absence never moves to another employee (the target could belong to another account)
    const fields = { ...data };
    delete fields.employeeId;
    return this.prisma.absence.update({ where: { id }, data: fields, include: { employee: true } });
  }

  async deleteAbsence(access: HrAccess, id: string) {
    logger.info('AbsenceService.deleteAbsence', { userId: access.userId, id });

    const existing = await this.prisma.absence.findFirst({
      where: { id, employee: access.employeeWhere },
      include: { employee: { select: { userId: true, organizationId: true } } },
    });
    if (!existing) return null;
    if (!access.canWrite(existing.employee)) throw new HrAdminOnlyError();

    await this.prisma.absence.delete({ where: { id } });
    return { success: true, id };
  }

  /**
   * @param entitlementDays - Annual entitlement (Labour Code: 20 days below 10 years of service, 26 from 10 years).
   * Default: the employee's stored entitlement, else 26. Null when the employee is not visible.
   */
  async getVacationBalance(access: HrAccess, employeeId: string, year: number, entitlementDays?: number) {
    logger.info('AbsenceService.getVacationBalance', { userId: access.userId, employeeId, year });

    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, ...access.employeeWhere },
    });

    if (!employee) return null;

    const totalEntitlement = entitlementDays ?? employee.vacationEntitlementDays ?? 26;
    const yearStart = new Date(year, 0, 1);
    const yearEnd = new Date(year + 1, 0, 1);

    const usedAbsences = await this.prisma.absence.aggregate({
      where: {
        employeeId,
        type: 'vacation',
        startDate: { gte: yearStart, lt: yearEnd },
      },
      _sum: { businessDays: true },
    });

    const usedDays = usedAbsences._sum.businessDays ?? 0;
    const remaining = totalEntitlement - usedDays;

    return { employeeId, year, totalEntitlement, usedDays, remaining };
  }
}
