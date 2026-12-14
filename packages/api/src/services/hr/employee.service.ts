import { PrismaClient, Prisma } from '@prisma/client';
import { logger } from '../../utils/logger';
import type { CreateEmployeeData, UpdateEmployeeData, EmployeeFilters } from '../../types/hr.types';
import { HrAdminOnlyError, HrLinkError, type HrAccess } from './hr-access';

export interface OrgMemberMatch {
  userId: string;
  email: string;
  name: string | null;
}

export class EmployeeService {
  constructor(private readonly prisma: PrismaClient) {}

  async getEmployees(access: HrAccess, filters?: Partial<EmployeeFilters>) {
    logger.info('EmployeeService.getEmployees', { userId: access.userId, filters });

    const {
      search,
      isActive,
      includeDeleted,
      limit = 20,
      offset = 0,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = filters ?? {};

    const extra: Prisma.EmployeeWhereInput = {};

    if (isActive !== undefined) {
      extra.isActive = isActive;
    }

    if (search) {
      extra.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { pesel: { contains: search, mode: 'insensitive' } },
        { nip: { contains: search, mode: 'insensitive' } },
      ];
    }

    // AND keeps the access filter intact: its own OR must never be widened by the search OR.
    const base = includeDeleted && access.canCreate ? access.historyWhere : access.employeeWhere;
    const where: Prisma.EmployeeWhereInput = { AND: [base, extra] };

    const [data, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        // id breaks ties (one import creates many cards at the same instant), so pages never overlap.
        orderBy: [{ [sortBy]: sortOrder }, { id: sortOrder }],
        skip: offset,
        take: limit,
      }),
      this.prisma.employee.count({ where }),
    ]);

    return { data, total, limit, offset };
  }

  async getEmployeeById(access: HrAccess, id: string) {
    logger.info('EmployeeService.getEmployeeById', { userId: access.userId, id });

    const employee = await this.prisma.employee.findFirst({
      where: { id, ...access.employeeWhere },
      include: { contracts: true },
    });

    return employee ?? null;
  }

  async createEmployee(access: HrAccess, data: CreateEmployeeData) {
    logger.info('EmployeeService.createEmployee', { userId: access.userId, firstName: data.firstName, lastName: data.lastName });

    if (!access.canCreate) throw new HrAdminOnlyError();
    return this.prisma.employee.create({ data: { ...data, ...access.createData } });
  }

  async updateEmployee(access: HrAccess, id: string, data: UpdateEmployeeData) {
    logger.info('EmployeeService.updateEmployee', { userId: access.userId, id });

    const existing = await this.findVisible(access, id);
    if (!existing) return null;
    if (!access.canWrite(existing)) throw new HrAdminOnlyError();

    const fields: Prisma.EmployeeUpdateInput = { ...data };
    const linkedUserId = data.linkedUserId ?? null;
    delete (fields as { linkedUserId?: unknown }).linkedUserId;
    // A link change is validated before anything is written, so a rejected link saves nothing.
    if (data.linkedUserId !== undefined && !(linkedUserId === null && existing.linkedUserId === null)) {
      await this.assertLinkable(access, existing, id, linkedUserId);
      (fields as Prisma.EmployeeUncheckedUpdateInput).linkedUserId = linkedUserId;
    }

    if (Object.keys(fields).length === 0) return existing;
    return linkGuard(this.prisma.employee.update({ where: { id }, data: fields }));
  }

  async deleteEmployee(access: HrAccess, id: string) {
    logger.info('EmployeeService.deleteEmployee', { userId: access.userId, id });

    const existing = await this.findVisible(access, id);
    if (!existing) return null;
    if (!access.canWrite(existing)) throw new HrAdminOnlyError();

    return this.prisma.employee.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  /**
   * Link an organization employee card to an organization member (null unlinks).
   * Admin of the employee's organization only; one card per member within the organization.
   */
  async linkEmployee(access: HrAccess, employeeId: string, linkedUserId: string | null) {
    logger.info('EmployeeService.linkEmployee', { userId: access.userId, employeeId, linked: linkedUserId !== null });

    const existing = await this.findVisible(access, employeeId);
    if (!existing) return null;
    if (linkedUserId === null && existing.linkedUserId === null) return existing;
    await this.assertLinkable(access, existing, employeeId, linkedUserId);
    return linkGuard(this.prisma.employee.update({ where: { id: employeeId }, data: { linkedUserId } }));
  }

  private async assertLinkable(
    access: HrAccess,
    existing: { userId: string | null; organizationId: string | null },
    employeeId: string,
    linkedUserId: string | null,
  ): Promise<void> {
    if (!access.organizationId) throw new HrLinkError('hr_no_organization');
    if (!access.canWrite(existing)) throw new HrAdminOnlyError();
    if (existing.organizationId === null) throw new HrLinkError('hr_link_invalid');

    if (linkedUserId !== null) {
      const memberUser = await this.prisma.user.findFirst({
        where: {
          id: linkedUserId,
          organizationId: existing.organizationId,
          orgMembershipStatus: 'active',
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!memberUser) throw new HrLinkError('hr_link_invalid');

      const taken = await this.prisma.employee.findFirst({
        where: {
          organizationId: existing.organizationId,
          linkedUserId,
          deletedAt: null,
          id: { not: employeeId },
        },
        select: { id: true },
      });
      if (taken) throw new HrLinkError('hr_link_taken');
    }
  }

  /** Active organization member whose email equals the employee's email (admin only). */
  async getLinkSuggestion(access: HrAccess, employeeId: string): Promise<OrgMemberMatch | null> {
    if (!access.organizationId) throw new HrLinkError('hr_no_organization');
    if (!access.isOrgAdmin) throw new HrAdminOnlyError();
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, organizationId: access.organizationId, deletedAt: null },
    });
    if (!employee?.email) return null;
    return this.findOrgMemberByEmail(access, employee.email);
  }

  /** Active member of the caller's organization with this email, case-insensitive (admin only). */
  async findOrgMemberByEmail(access: HrAccess, email: string): Promise<OrgMemberMatch | null> {
    if (!access.organizationId) throw new HrLinkError('hr_no_organization');
    if (!access.isOrgAdmin) throw new HrAdminOnlyError();
    const user = await this.prisma.user.findFirst({
      where: {
        organizationId: access.organizationId,
        orgMembershipStatus: 'active',
        deletedAt: null,
        email: { equals: email.trim(), mode: 'insensitive' },
      },
      select: { id: true, email: true, firstName: true, lastName: true },
    });
    if (!user) return null;
    const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || null;
    return { userId: user.id, email: user.email, name };
  }

  private findVisible(access: HrAccess, id: string) {
    return this.prisma.employee.findFirst({ where: { id, ...access.employeeWhere } });
  }
}

/** The partial unique index (organization, linked member) closes the race between two concurrent links. */
async function linkGuard<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HrLinkError('hr_link_taken');
    throw e;
  }
}
