import { HrImportService } from '../hr-import.service';
import { buildHrAccess } from '../../hr-access';
import { planImport, emptySummary } from '../planner';
import { parseHrFile } from '../parse';
import { exportEmployeesCsv } from '../export';
import type { PayrollRow, ParsedHrFile } from '../types';
import { xlsx, EMPLOYEE_HEADERS, employeeRow, PAYROLL_HEADERS, payrollRow } from '../test-helpers/fixtures';
import { emp, snap, TODAY } from '../test-helpers/snapshot';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('admin-1', { type: 'organization', id: 'org-1', isOrgAdmin: true });
const member = buildHrAccess('member-1', { type: 'organization', id: 'org-1', isOrgAdmin: false });

function makePrisma(seed: { employees?: unknown[]; imports?: unknown[] } = {}) {
  const tx = {
    employee: { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) },
    employmentContract: { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) },
    payrollRecord: {
      create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    hrImport: {
      create: jest.fn().mockResolvedValue({ id: 'imp-1' }), update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    employee: { findMany: jest.fn().mockResolvedValue(seed.employees ?? []) },
    employmentContract: { findMany: jest.fn().mockResolvedValue([]) },
    payrollRecord: { findMany: jest.fn().mockResolvedValue([]) },
    hrImport: {
      findFirst: jest.fn().mockResolvedValue((seed.imports ?? [])[0] ?? null),
      findMany: jest.fn().mockResolvedValue(seed.imports ?? []),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown, _opts?: { timeout?: number }) => fn(tx)),
  };
  return { prisma: prisma as never, tx, raw: prisma };
}

describe('review fixes — service', () => {
  it('writes null (not the column default 0) for tax base and ZUS components of a wFirma payroll row', async () => {
    const { prisma, tx } = makePrisma();
    await new HrImportService(prisma, () => TODAY).importFile(admin, await xlsx(PAYROLL_HEADERS, [payrollRow()]), 'Tabela.xlsx');
    const data = tx.payrollRecord.create.mock.calls[0][0].data;
    for (const k of ['taxBase', 'zusEmerytalne', 'zusRentowe', 'zusChorobowe', 'zusZdrowotne', 'zusEmerytalneEmployer',
      'zusRentoweEmployer', 'zusWypadkowe', 'zusFP', 'zusFGSP']) {
      expect(data[k]).toBeNull();
    }
  });

  it('a member uploading a file that is not an HR export gets not_hr_file, not hr_admin_only', async () => {
    const { prisma } = makePrisma();
    const svc = new HrImportService(prisma, () => TODAY);
    await expect(svc.importFile(member, await xlsx(['Konto', 'Saldo'], [['1', 2]]), 'rzis.xlsx'))
      .rejects.toMatchObject({ code: 'not_hr_file' });
  });

  it('matches former (deleted) employees: the snapshot uses the history scope', async () => {
    const { prisma, raw } = makePrisma();
    await new HrImportService(prisma, () => TODAY).importFile(admin, await xlsx(EMPLOYEE_HEADERS, [employeeRow()]), 'p.xlsx');
    expect(raw.employee.findMany.mock.calls[0][0].where).toEqual(admin.historyWhere);
  });

  it('runs the import transaction with a long timeout', async () => {
    const { prisma, raw } = makePrisma();
    await new HrImportService(prisma, () => TODAY).importFile(admin, await xlsx(EMPLOYEE_HEADERS, [employeeRow()]), 'p.xlsx');
    expect(raw.$transaction.mock.calls[0][1]).toMatchObject({ timeout: expect.any(Number) });
    expect(raw.$transaction.mock.calls[0][1]!.timeout!).toBeGreaterThanOrEqual(60_000);
  });

  it('a second confirm of the same import (double click) applies nothing', async () => {
    const pending = [{ index: 0, kind: 'employees', name: 'Jan Kowalski', reason: 'unknown_person', candidates: [],
      data: { firstName: 'Jan', lastName: 'Kowalski', hasPesel: true, dateOfBirth: null, email: null, phone: null,
        taxOffice: null, street: null, zip: null, city: null } }];
    const imp = { id: 'imp-1', kind: 'employees', status: 'needs_confirmation', summary: emptySummary(), pendingRows: pending };
    const { prisma, tx } = makePrisma({ employees: [emp({ id: 'e9', firstName: 'Anna', lastName: 'Nowak', pesel: null })], imports: [imp] });
    tx.hrImport.updateMany.mockResolvedValue({ count: 0 }); // another confirm already took it
    await expect(new HrImportService(prisma, () => TODAY).confirm(admin, 'imp-1', { create: [0] }))
      .rejects.toMatchObject({ code: 'hr_import_not_pending' });
    expect(tx.employee.create).not.toHaveBeenCalled();
  });
});

const prow = (o: Partial<PayrollRow> = {}): PayrollRow => ({
  person: 'Kowalski Jan', paidDate: new Date(Date.UTC(2026, 11, 1)), list: '1/12/2026', contractNumber: 'UZ 3/2026',
  period: '2026-12', paid: 5500, remaining: 0, net: 5500, gross: 6924.18, cost: 6924.18, bonus: 0, tax: null,
  zusEmployee: null, zusEmployer: null, ...o,
});
const pfile = (rows: PayrollRow[]): ParsedHrFile => ({ kind: 'payroll', rows, hasTax: false, hasZus: false });

describe('review fixes — planner', () => {
  it('a payroll row with an unknown non-board contract creates no empty card on the first import', () => {
    const plan = planImport(pfile([prow()]), snap(), { today: TODAY });
    expect(plan.ops.filter((o) => o.op === 'createEmployee')).toHaveLength(0);
    expect(plan.summary.cardsCreated).toBe(0);
    expect(plan.summary.skipped).toEqual([{ reason: 'unknown_contract_type', count: 1 }]);
  });

  it('"create" for an ambiguous name makes a new card instead of holding the row again', () => {
    const twins = [emp({ id: 'a', pesel: null }), emp({ id: 'b', pesel: null })];
    const file: ParsedHrFile = { kind: 'payroll', rows: [prow({ contractNumber: 'OZ 1/2026' })], hasTax: false, hasZus: false };
    const plan = planImport(file, snap({ employees: twins }), { today: TODAY, allowCreate: () => true });
    expect(plan.pending).toHaveLength(0);
    expect(plan.ops.filter((o) => o.op === 'createEmployee')).toHaveLength(1);
  });
});

describe('review fixes — parse', () => {
  it('restores the leading zero of a PESEL stored as a number', async () => {
    const parsed = await parseHrFile(await xlsx(EMPLOYEE_HEADERS, [employeeRow({ PESEL: 2070803628 })]), 'p.xlsx');
    expect(parsed.kind === 'employees' && parsed.rows[0].pesel).toBe('02070803628');
  });

  it('drops a PESEL that is not 11 digits', async () => {
    const parsed = await parseHrFile(await xlsx(EMPLOYEE_HEADERS, [employeeRow({ PESEL: '12345' })]), 'p.xlsx');
    expect(parsed.kind === 'employees' && parsed.rows[0].pesel).toBeNull();
  });

  it('refuses a bank account stored as a number (precision already lost)', async () => {
    const parsed = await parseHrFile(await xlsx(EMPLOYEE_HEADERS, [employeeRow({ 'Numer rachunku bankowego': Number('61109010140000071219812874') })]), 'p.xlsx');
    expect(parsed.kind === 'employees' && parsed.rows[0].bankAccount).toBeNull();
  });
});

describe('review fixes — export', () => {
  const card = (o: Record<string, unknown>) => ({
    firstName: 'Jan', lastName: 'Kowalski', pesel: null, dateOfBirth: null, email: null, phone: null, bankAccount: null,
    taxOffice: null, street: null, zip: null, city: null, ...o,
  });
  const prismaWith = (rows: unknown[]) => ({ employee: { findMany: jest.fn().mockResolvedValue(rows) } }) as never;

  it('keeps a phone number starting with + intact for wFirma', async () => {
    const csv = await exportEmployeesCsv(admin, prismaWith([card({ phone: '+48 600 100 200' })]));
    expect(csv).toContain(',+48 600 100 200,');
    expect(csv).not.toContain("'+48");
  });

  it('still neutralizes a formula starting with + followed by a non-digit', async () => {
    const csv = await exportEmployeesCsv(admin, prismaWith([card({ city: '+SUM(A1)' })]));
    expect(csv).toContain("'+SUM(A1)");
  });
});
