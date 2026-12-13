import { exportEmployeesCsv, WFIRMA_EMPLOYEE_HEADERS } from '../export';
import { parseHrFile } from '../parse';
import { buildHrAccess } from '../../hr-access';
import { EMPLOYEE_HEADERS } from '../test-helpers/fixtures';

const admin = buildHrAccess('a1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('m1', { type: 'organization', id: 'o1', isOrgAdmin: false });

const card = (o: Record<string, unknown> = {}) => ({
  firstName: 'Jan', lastName: 'Kowalski', pesel: '44051401359', dateOfBirth: new Date(Date.UTC(1944, 4, 14)),
  email: 'jan@example.com', phone: '+48 600 100 200', bankAccount: 'PL61109010140000071219812874',
  taxOffice: 'US Warszawa', street: 'Prosta 5/2', zip: '00-001', city: 'Warszawa', ...o,
});
const prismaWith = (rows: unknown[]) => ({ employee: { findMany: jest.fn().mockResolvedValue(rows) } }) as any;

describe('exportEmployeesCsv', () => {
  it('starts with a BOM and the 32 wFirma headers in order', async () => {
    const csv = await exportEmployeesCsv(admin, prismaWith([]));
    expect(csv.startsWith('﻿')).toBe(true);
    expect(WFIRMA_EMPLOYEE_HEADERS).toEqual(EMPLOYEE_HEADERS);
    expect(csv.slice(1).split('\r\n')[0]).toBe(EMPLOYEE_HEADERS.join(','));
  });

  it('writes one row per visible employee with PESEL and birth date', async () => {
    const prisma = prismaWith([card()]);
    const csv = await exportEmployeesCsv(admin, prisma);
    const line = csv.split('\r\n')[1].split(',');
    expect(line[0]).toBe('Jan');
    expect(line[3]).toBe('44051401359');
    expect(line[8]).toBe('1944-05-14');
    expect(prisma.employee.findMany.mock.calls[0][0].where).toEqual(admin.aggregateWhere);
  });

  it('quotes values with commas and escapes quotes', async () => {
    const csv = await exportEmployeesCsv(admin, prismaWith([card({ street: 'Długa 1, "B"' })]));
    expect(csv).toContain('"Długa 1, ""B"""');
  });

  it('neutralizes a value starting with "="', async () => {
    const csv = await exportEmployeesCsv(admin, prismaWith([card({ city: '=HYPERLINK("x")' })]));
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('refuses a member with hr_admin_only', async () => {
    await expect(exportEmployeesCsv(member, prismaWith([]))).rejects.toMatchObject({ code: 'hr_admin_only' });
  });

  it('round-trips: parseHrFile on the exported CSV yields the same PESEL', async () => {
    const csv = await exportEmployeesCsv(admin, prismaWith([card()]));
    const parsed = await parseHrFile(Buffer.from(csv, 'utf8'), 'pracownicy_wfirma.csv');
    expect(parsed.kind).toBe('employees');
    if (parsed.kind === 'employees') expect(parsed.rows[0]).toMatchObject({ pesel: '44051401359', city: 'Warszawa' });
  });
});
