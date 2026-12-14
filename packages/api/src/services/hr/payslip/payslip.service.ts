/**
 * Payslips: the employer shown on them (name + NIP) and, in the next step, the PDF downloads.
 * Organization records print Organization.nip (set by an org admin); personal records print the
 * owner's KSeF NIP. An empty or invalid NIP is omitted, never guessed from someone else's settings.
 */
import type { PrismaClient } from '@prisma/client';
import { HrAdminOnlyError, type HrAccess } from '../hr-access';
import { isChecksAdmin } from '../checks/hr-checks.service';
import { isValidNip, normalizeNip } from './nip';
import type { Employer } from './view';

export type PayslipErrorCode = 'hr_invalid_nip' | 'hr_employer_personal' | 'hr_payslips_empty' | 'hr_payslip_not_found';

export class PayslipError extends Error {
  constructor(readonly code: PayslipErrorCode) {
    super(code);
    this.name = 'PayslipError';
  }
}

export interface EmployerInfo {
  name: string;
  nip: string | null;
  editable: boolean;
}

function validOrNull(nip: string | null | undefined): string | null {
  if (!nip) return null;
  const n = normalizeNip(nip);
  return isValidNip(n) ? n : null;
}

export class PayslipService {
  constructor(
    protected readonly prisma: PrismaClient,
    protected readonly clock: () => Date = () => new Date(),
  ) {}

  /** The employer of records owned by an organization or (personal records) by a user. */
  async employerFor(owner: { organizationId: string | null; userId: string | null }): Promise<Employer> {
    if (owner.organizationId) {
      const org = await this.prisma.organization.findUnique({ where: { id: owner.organizationId }, select: { name: true, nip: true } });
      return { name: org?.name ?? '', nip: validOrNull(org?.nip) };
    }
    if (!owner.userId) return { name: '', nip: null };
    const [user, ksef] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: owner.userId }, select: { firstName: true, lastName: true, email: true } }),
      this.prisma.kSeFConfig.findUnique({ where: { userId: owner.userId }, select: { ksefNip: true } }),
    ]);
    const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email || '';
    return { name, nip: validOrNull(ksef?.ksefNip) };
  }

  async getEmployer(access: HrAccess): Promise<EmployerInfo> {
    const employer = await this.employerFor({ organizationId: access.organizationId, userId: access.userId });
    return { ...employer, editable: access.organizationId !== null && access.isOrgAdmin };
  }

  async setEmployerNip(access: HrAccess, nip: string | null): Promise<EmployerInfo> {
    if (!isChecksAdmin(access)) throw new HrAdminOnlyError();
    if (access.organizationId === null) throw new PayslipError('hr_employer_personal');
    const value = nip === null || nip.trim() === '' ? null : normalizeNip(nip);
    if (value !== null && !isValidNip(value)) throw new PayslipError('hr_invalid_nip');
    const org = await this.prisma.organization.update({
      where: { id: access.organizationId },
      data: { nip: value },
      select: { name: true, nip: true },
    });
    return { name: org.name, nip: org.nip ?? null, editable: true };
  }
}
