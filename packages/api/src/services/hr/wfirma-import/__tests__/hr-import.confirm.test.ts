import { HrImportService } from '../hr-import.service';
import { buildHrAccess } from '../../hr-access';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('admin-1', { type: 'organization', id: 'org-1', isOrgAdmin: true });
const TODAY = new Date(Date.UTC(2026, 11, 13));

const card = (id: string, firstName = 'Jan', lastName = 'Kowalski') => ({
  id, firstName, lastName, pesel: null, externalSource: 'wfirma', dateOfBirth: null, email: null, phone: null,
  bankAccount: null, taxOffice: null, street: null, zip: null, city: null,
});
const heldPayroll = (index: number, reason = 'ambiguous') => ({
  index, kind: 'payroll', name: 'Kowalski Jan', reason,
  data: {
    person: 'Kowalski Jan', paidDate: '2026-12-01T00:00:00.000Z', list: '1/12/2026', contractNumber: 'OZ 21/2026',
    period: '2026-12', paid: 5500, remaining: 0, net: 5500, gross: 6924.18, cost: 6924.18, bonus: 0, tax: null,
    zusEmployee: null, zusEmployer: null,
  },
});
const summary = { created: 0, cardsCreated: 0, updated: 0, unchanged: 0, replacedCalculated: 0, linkedContracts: 0, skipped: [], held: 1, missingTaxZus: true };

function makePrisma(imp: unknown, employees: unknown[]) {
  const tx = {
    employee: { create: jest.fn(), update: jest.fn() },
    employmentContract: { create: jest.fn(), update: jest.fn() },
    payrollRecord: { create: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
    hrImport: { create: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const raw = {
    employee: { findMany: jest.fn().mockResolvedValue(employees) },
    employmentContract: { findMany: jest.fn().mockResolvedValue([]) },
    payrollRecord: { findMany: jest.fn().mockResolvedValue([]) },
    hrImport: { findFirst: jest.fn().mockResolvedValue(imp), findMany: jest.fn().mockResolvedValue(imp ? [imp] : []) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { svc: new HrImportService(raw as never, () => TODAY), tx, raw };
}

const pendingImport = (rows: unknown[]) => ({
  id: 'imp-1', kind: 'payroll', status: 'needs_confirmation', summary, pendingRows: rows, organizationId: 'org-1',
});

describe('HrImportService.confirm', () => {
  it('confirm appends periods', async () => {
    const { svc, tx } = makePrisma({ ...pendingImport([heldPayroll(3)]), periods: ['2026-10'], changes: null }, [card('e1'), card('e2')]);
    await svc.confirm(admin, 'imp-1', { assign: [{ index: 3, employeeId: 'e2' }] });
    expect(tx.hrImport.updateMany.mock.calls[0][0].data.periods).toEqual(['2026-10', '2026-12']);
  });

  it('assigns a held row to the chosen card and marks the import applied', async () => {
    const { svc, tx, raw } = makePrisma(pendingImport([heldPayroll(3)]), [card('e1'), card('e2')]);
    const result = await svc.confirm(admin, 'imp-1', { assign: [{ index: 3, employeeId: 'e2' }] });

    expect(raw.hrImport.findFirst.mock.calls[0][0].where).toEqual({ id: 'imp-1', organizationId: 'org-1' });
    const created = tx.payrollRecord.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ employeeId: 'e2', period: '2026-12', source: 'wfirma', netAmount: 5500 });
    expect(created.paidAt).toEqual(new Date(Date.UTC(2026, 11, 1)));
    expect(tx.hrImport.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'applied' });
    expect(result).toMatchObject({ status: 'applied', pending: [] });
    expect(result.summary).toMatchObject({ created: 1, held: 0 });
  });

  it('create makes one card for several held rows of the same person', async () => {
    const rows = [heldPayroll(0, 'unknown_person'), { ...heldPayroll(1, 'unknown_person'), data: { ...heldPayroll(1).data, list: '1/11/2026', period: '2026-11' } }];
    const { svc, tx } = makePrisma(pendingImport(rows), [card('e9', 'Anna', 'Nowak')]);
    await svc.confirm(admin, 'imp-1', { create: [0, 1] });
    expect(tx.employee.create).toHaveBeenCalledTimes(1);
    expect(tx.payrollRecord.create).toHaveBeenCalledTimes(2);
  });

  it('skip drops a row and leaves other rows pending', async () => {
    const { svc, tx } = makePrisma(pendingImport([heldPayroll(0), heldPayroll(1)]), [card('e1'), card('e2')]);
    const result = await svc.confirm(admin, 'imp-1', { skip: [0] });
    expect(tx.payrollRecord.create).not.toHaveBeenCalled();
    expect(result.status).toBe('needs_confirmation');
    expect(result.pending.map((p) => p.index)).toEqual([1]);
  });

  it('rejects an employeeId outside the caller scope', async () => {
    const { svc, tx } = makePrisma(pendingImport([heldPayroll(0)]), [card('e1')]);
    await expect(svc.confirm(admin, 'imp-1', { assign: [{ index: 0, employeeId: 'foreign' }] })).rejects.toMatchObject({ code: 'hr_invalid_assignment' });
    expect(tx.hrImport.updateMany).not.toHaveBeenCalled();
  });

  it('confirm on an applied import throws hr_import_not_pending', async () => {
    const { svc } = makePrisma({ ...pendingImport([]), status: 'applied' }, []);
    await expect(svc.confirm(admin, 'imp-1', { skip: [0] })).rejects.toMatchObject({ code: 'hr_import_not_pending' });
  });

  it('an import of another scope is not found', async () => {
    const { svc } = makePrisma(null, []);
    await expect(svc.confirm(admin, 'imp-x', {})).rejects.toMatchObject({ code: 'hr_import_not_found' });
  });

  it('create of a held employee row makes the card without PESEL', async () => {
    const held = {
      index: 0, kind: 'employees', name: 'Jan Kowalski', reason: 'unknown_person',
      data: { firstName: 'Jan', lastName: 'Kowalski', hasPesel: true, dateOfBirth: '1944-05-14T00:00:00.000Z', email: 'jan@example.com', phone: null, taxOffice: null, street: null, zip: null, city: null },
    };
    const { svc, tx } = makePrisma({ ...pendingImport([held]), kind: 'employees' }, [card('e9', 'Anna', 'Nowak')]);
    await svc.confirm(admin, 'imp-1', { create: [0] });
    const data = tx.employee.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ firstName: 'Jan', lastName: 'Kowalski', email: 'jan@example.com', organizationId: 'org-1' });
    expect(data.dateOfBirth).toEqual(new Date(Date.UTC(1944, 4, 14)));
    expect(data.pesel).toBeUndefined();
  });
});

describe('HrImportService.list', () => {
  it('returns only imports of the caller scope', async () => {
    const { svc, raw } = makePrisma(pendingImport([heldPayroll(0)]), []);
    const rows = await svc.list(admin);
    expect(raw.hrImport.findMany.mock.calls[0][0].where).toEqual({ organizationId: 'org-1' });
    expect(rows[0]).toMatchObject({ id: 'imp-1', kind: 'payroll', status: 'needs_confirmation' });
    expect(rows[0].pending).toHaveLength(1);
  });

  it('personal scope lists the user imports without an organization', async () => {
    const solo = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });
    const { svc, raw } = makePrisma(null, []);
    await svc.list(solo);
    expect(raw.hrImport.findMany.mock.calls[0][0].where).toEqual({ userId: 'u1', organizationId: null });
  });
});
