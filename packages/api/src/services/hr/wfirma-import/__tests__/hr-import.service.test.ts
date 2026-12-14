import { HrImportService } from '../hr-import.service';
import { buildHrAccess } from '../../hr-access';
import { logger } from '../../../../utils/logger';
import { xlsx, EMPLOYEE_HEADERS, employeeRow } from '../test-helpers/fixtures';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('admin-1', { type: 'organization', id: 'org-1', isOrgAdmin: true });
const member = buildHrAccess('member-1', { type: 'organization', id: 'org-1', isOrgAdmin: false });
const TODAY = new Date(Date.UTC(2026, 11, 13));

function makePrisma(seed: { employees?: unknown[]; imports?: unknown[] } = {}) {
  const tx = {
    employee: { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) },
    employmentContract: { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) },
    payrollRecord: {
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    hrImport: { create: jest.fn().mockResolvedValue({ id: 'imp-1' }), update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    employee: { findMany: jest.fn().mockResolvedValue(seed.employees ?? []) },
    employmentContract: { findMany: jest.fn().mockResolvedValue([]) },
    payrollRecord: { findMany: jest.fn().mockResolvedValue([]) },
    hrImport: {
      findFirst: jest.fn().mockResolvedValue((seed.imports ?? [])[0] ?? null),
      findMany: jest.fn().mockResolvedValue(seed.imports ?? []),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma: prisma as never, tx, raw: prisma };
}

describe('HrImportService.importFile', () => {
  it('importFile stores changes and periods', async () => {
    const { prisma, tx } = makePrisma();
    const svc = new HrImportService(prisma, () => TODAY);
    await svc.importFile(admin, await xlsx(EMPLOYEE_HEADERS, [employeeRow()]), 'pracownicy.xlsx');
    const data = tx.hrImport.create.mock.calls[0][0].data;
    expect(data.periods).toEqual([]);
    expect(data).toHaveProperty('changes');
  });

  it('refuses a member with hr_admin_only and writes nothing', async () => {
    const { prisma, raw } = makePrisma();
    const svc = new HrImportService(prisma, () => TODAY);
    const buf = await xlsx(EMPLOYEE_HEADERS, [employeeRow()]);
    await expect(svc.importFile(member, buf, 'p.xlsx')).rejects.toMatchObject({ code: 'hr_admin_only' });
    expect(raw.$transaction).not.toHaveBeenCalled();
  });

  it('creates the cards in the organization scope and records an applied import', async () => {
    const { prisma, tx, raw } = makePrisma();
    const svc = new HrImportService(prisma, () => TODAY);
    const result = await svc.importFile(admin, await xlsx(EMPLOYEE_HEADERS, [employeeRow()]), 'pracownicy.xlsx');

    expect(raw.employee.findMany.mock.calls[0][0].where).toEqual(admin.historyWhere);
    expect(tx.employee.create.mock.calls[0][0].data).toMatchObject({
      firstName: 'Jan', lastName: 'Kowalski', pesel: '44051401359', externalSource: 'wfirma',
      userId: 'admin-1', organizationId: 'org-1',
    });
    expect(tx.hrImport.create.mock.calls[0][0].data).toMatchObject({
      userId: 'admin-1', organizationId: 'org-1', kind: 'employees', status: 'applied', fileName: 'pracownicy.xlsx',
    });
    expect(result).toMatchObject({ importId: 'imp-1', kind: 'employees', status: 'applied', pending: [] });
  });

  it('records needs_confirmation with pending rows when a later import meets an unknown person', async () => {
    const known = {
      id: 'e9', firstName: 'Anna', lastName: 'Nowak', pesel: '02070803628', externalSource: 'wfirma', dateOfBirth: null,
      email: null, phone: null, bankAccount: null, taxOffice: null, street: null, zip: null, city: null,
    };
    const { prisma, tx } = makePrisma({ employees: [known] });
    const svc = new HrImportService(prisma, () => TODAY);
    const result = await svc.importFile(admin, await xlsx(EMPLOYEE_HEADERS, [employeeRow()]), 'p.xlsx');
    expect(result.status).toBe('needs_confirmation');
    expect(tx.employee.create).not.toHaveBeenCalled();
    const stored = JSON.stringify(tx.hrImport.create.mock.calls[0][0].data.pendingRows);
    expect(stored).toContain('Jan Kowalski');
    expect(stored).not.toContain('44051401359');
  });

  it('logs counts only (no names or PESEL)', async () => {
    const { prisma } = makePrisma();
    const svc = new HrImportService(prisma, () => TODAY);
    await svc.importFile(admin, await xlsx(EMPLOYEE_HEADERS, [employeeRow()]), 'p.xlsx');
    const logged = JSON.stringify((logger.info as jest.Mock).mock.calls);
    expect(logged).not.toContain('Kowalski');
    expect(logged).not.toContain('44051401359');
    expect(logged).toContain('"created":1');
  });

  it('rejects a file that is not an HR export with not_hr_file', async () => {
    const { prisma } = makePrisma();
    const svc = new HrImportService(prisma, () => TODAY);
    await expect(svc.importFile(admin, await xlsx(['Konto', 'Saldo'], [['1', 2]]), 'x.xlsx')).rejects.toMatchObject({ code: 'not_hr_file' });
  });
});
