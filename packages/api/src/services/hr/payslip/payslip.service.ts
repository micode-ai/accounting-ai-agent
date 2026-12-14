/**
 * Payslips: the employer shown on them (name + NIP) and, in the next step, the PDF downloads.
 * Organization records print Organization.nip (set by an org admin); personal records print the
 * owner's KSeF NIP. An empty or invalid NIP is omitted, never guessed from someone else's settings.
 */
import type { PrismaClient } from '@prisma/client';
import { HrAdminOnlyError, type HrAccess } from '../hr-access';
import { isChecksAdmin } from '../checks/hr-checks.service';
import { isValidNip, normalizeNip } from './nip';
import { renderPayslips } from './render';
import { buildPayslipView, type Employer, type PayslipRecord } from './view';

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
  /** A NIP is stored (e.g. in KSeF settings) but fails the checksum, so it is not printed. */
  nipInvalid: boolean;
  editable: boolean;
}

function validOrNull(nip: string | null | undefined): string | null {
  if (!nip) return null;
  const n = normalizeNip(nip);
  return isValidNip(n) ? n : null;
}

export interface PayslipFile {
  buffer: Buffer;
  fileName: string;
}

type LoadedRecord = PayslipRecord & { employee: PayslipRecord['employee'] & { userId: string | null; organizationId: string | null } };

export class PayslipService {
  constructor(
    protected readonly prisma: PrismaClient,
    protected readonly clock: () => Date = () => new Date(),
  ) {}

  /** The employer of records owned by an organization or (personal records) by a user. */
  async employerFor(owner: { organizationId: string | null; userId: string | null }): Promise<Employer> {
    const { name, nip } = await this.employerRaw(owner);
    return { name, nip };
  }

  private async employerRaw(owner: { organizationId: string | null; userId: string | null }): Promise<Employer & { nipInvalid: boolean }> {
    if (owner.organizationId) {
      const org = await this.prisma.organization.findUnique({ where: { id: owner.organizationId }, select: { name: true, nip: true } });
      const nip = validOrNull(org?.nip);
      return { name: org?.name ?? '', nip, nipInvalid: !!org?.nip && nip === null };
    }
    if (!owner.userId) return { name: '', nip: null, nipInvalid: false };
    const [user, ksef] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: owner.userId }, select: { firstName: true, lastName: true, email: true } }),
      this.prisma.kSeFConfig.findUnique({ where: { userId: owner.userId }, select: { ksefNip: true } }),
    ]);
    const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email || '';
    const nip = validOrNull(ksef?.ksefNip);
    return { name, nip, nipInvalid: !!ksef?.ksefNip && nip === null };
  }

  /** One payslip; every card the caller can see, former ones included (payroll of former employees stays downloadable). Not visible = not found. */
  async single(access: HrAccess, recordId: string): Promise<PayslipFile> {
    const record = (await this.prisma.payrollRecord.findFirst({
      where: { id: recordId, employee: access.visibleHistoryWhere },
      include: { employee: true, contract: true },
    })) as unknown as LoadedRecord | null;
    if (!record) throw new PayslipError('hr_payslip_not_found');
    const buffer = await renderPayslips([await this.viewOf(access, record)]);
    return { buffer, fileName: `pasek-${record.period}-${record.id.slice(0, 8)}.pdf` };
  }

  /** Every payslip of a month in one file, sorted by last then first name; admin or JDG owner only. */
  async month(access: HrAccess, period: string): Promise<PayslipFile> {
    if (!isChecksAdmin(access)) throw new HrAdminOnlyError();
    const records = (await this.prisma.payrollRecord.findMany({
      where: { period, employee: access.historyWhere },
      include: { employee: true, contract: true },
    })) as unknown as LoadedRecord[];
    if (records.length === 0) throw new PayslipError('hr_payslips_empty');
    records.sort((a, b) =>
      a.employee.lastName.localeCompare(b.employee.lastName, 'pl') || a.employee.firstName.localeCompare(b.employee.firstName, 'pl'));
    // One employer lookup per owner (all rows of an organization share it).
    const employers = new Map<string, Promise<Employer>>();
    const views = [];
    for (const r of records) {
      const key = `${r.employee.organizationId ?? ''}|${r.employee.organizationId ? '' : r.employee.userId ?? ''}`;
      if (!employers.has(key)) employers.set(key, this.employerFor({ organizationId: r.employee.organizationId, userId: r.employee.userId }));
      views.push(await this.viewOf(access, r, await employers.get(key)!));
    }
    return { buffer: await renderPayslips(views), fileName: `paski-${period}.pdf` };
  }

  /** The employer block only for someone who can write the record (same rule as redactEmployerCost). */
  private async viewOf(access: HrAccess, record: LoadedRecord, known?: Employer) {
    const employer = known ?? await this.employerFor({ organizationId: record.employee.organizationId, userId: record.employee.userId });
    return buildPayslipView(record, employer, { includeEmployerCost: access.canWrite(record.employee), generatedAt: this.clock() });
  }

  async getEmployer(access: HrAccess): Promise<EmployerInfo> {
    const employer = await this.employerRaw({ organizationId: access.organizationId, userId: access.userId });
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
    return { name: org.name, nip: org.nip ?? null, nipInvalid: false, editable: true };
  }
}
