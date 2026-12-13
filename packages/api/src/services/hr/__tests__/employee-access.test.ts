import { EmployeeService } from '../employee.service';
import { buildHrAccess, HrAdminOnlyError, HrLinkError } from '../hr-access';

const member = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: false });
const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });

const orgCard = { id: 'e1', userId: 'u9', organizationId: 'o1', linkedUserId: 'u1', email: 'JAN@x.pl' };

function makePrisma(over: Record<string, unknown> = {}) {
  return {
    employee: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'new', ...data })),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...orgCard, ...data })),
    },
    user: { findFirst: jest.fn().mockResolvedValue(null) },
    ...over,
  } as any;
}

describe('EmployeeService under HR access', () => {
  it('search is combined with the access filter, never replacing it', async () => {
    const prisma = makePrisma();
    await new EmployeeService(prisma).getEmployees(member, { search: 'Jan' });
    const where = prisma.employee.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toEqual(member.employeeWhere);
    expect(where.AND[1].OR).toEqual(
      expect.arrayContaining([{ firstName: { contains: 'Jan', mode: 'insensitive' } }]),
    );
    expect(where.OR).toBeUndefined();
  });

  it('getEmployeeById filters by the access filter', async () => {
    const prisma = makePrisma();
    await new EmployeeService(prisma).getEmployeeById(member, 'e2');
    expect(prisma.employee.findFirst.mock.calls[0][0].where).toEqual({ id: 'e2', ...member.employeeWhere });
  });

  it('a member cannot create an employee', async () => {
    const prisma = makePrisma();
    await expect(new EmployeeService(prisma).createEmployee(member, { firstName: 'A', lastName: 'B' } as any))
      .rejects.toBeInstanceOf(HrAdminOnlyError);
    expect(prisma.employee.create).not.toHaveBeenCalled();
  });

  it('an admin creates organization employees', async () => {
    const prisma = makePrisma();
    await new EmployeeService(prisma).createEmployee(admin, { firstName: 'A', lastName: 'B' } as any);
    expect(prisma.employee.create.mock.calls[0][0].data).toMatchObject({ userId: 'u1', organizationId: 'o1' });
  });

  it('a member cannot update their own organization card', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(orgCard);
    await expect(new EmployeeService(prisma).updateEmployee(member, 'e1', { phone: '1' }))
      .rejects.toBeInstanceOf(HrAdminOnlyError);
    expect(prisma.employee.update).not.toHaveBeenCalled();
  });

  it('updating a record outside the access filter returns null', async () => {
    const prisma = makePrisma();
    expect(await new EmployeeService(prisma).updateEmployee(member, 'e2', { phone: '1' })).toBeNull();
    expect(await new EmployeeService(prisma).deleteEmployee(member, 'e2')).toBeNull();
  });

  it('a member cannot delete their own organization card', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(orgCard);
    await expect(new EmployeeService(prisma).deleteEmployee(member, 'e1')).rejects.toBeInstanceOf(HrAdminOnlyError);
  });
});

describe('linkEmployee', () => {
  it('rejects a user who is not an active member of the organization', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValueOnce(orgCard);
    await expect(new EmployeeService(prisma).linkEmployee(admin, 'e1', 'u5')).rejects.toMatchObject({
      code: 'hr_link_invalid',
    });
    expect(prisma.user.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'u5', organizationId: 'o1', orgMembershipStatus: 'active',
    });
  });

  it('rejects linking a member already linked to another employee', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValueOnce(orgCard).mockResolvedValueOnce({ id: 'e7' });
    prisma.user.findFirst.mockResolvedValue({ id: 'u5' });
    const err = await new EmployeeService(prisma).linkEmployee(admin, 'e1', 'u5').catch((e) => e);
    expect(err).toBeInstanceOf(HrLinkError);
    expect(err.code).toBe('hr_link_taken');
    expect(prisma.employee.update).not.toHaveBeenCalled();
  });

  it('links a free active member', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValueOnce(orgCard).mockResolvedValueOnce(null);
    prisma.user.findFirst.mockResolvedValue({ id: 'u5' });
    await new EmployeeService(prisma).linkEmployee(admin, 'e1', 'u5');
    expect(prisma.employee.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { linkedUserId: 'u5' } });
  });

  it('unlinking always works for the admin', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValueOnce(orgCard);
    await new EmployeeService(prisma).linkEmployee(admin, 'e1', null);
    expect(prisma.employee.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { linkedUserId: null } });
  });

  it('a member cannot link', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValueOnce(orgCard);
    await expect(new EmployeeService(prisma).linkEmployee(member, 'e1', 'u1')).rejects.toBeInstanceOf(HrAdminOnlyError);
  });

  it('updateEmployee with linkedUserId routes through the link checks', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(orgCard);
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(new EmployeeService(prisma).updateEmployee(admin, 'e1', { linkedUserId: 'u5' }))
      .rejects.toMatchObject({ code: 'hr_link_invalid' });
  });
});

describe('link validation before writing', () => {
  const solo = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });
  const personalCard = { id: 'e3', userId: 'u1', organizationId: null, linkedUserId: null };

  it('linkedUserId null on a card without a link is a no-op (personal card, solo user)', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(personalCard);
    await new EmployeeService(prisma).updateEmployee(solo, 'e3', { phone: '1', linkedUserId: null });
    expect(prisma.employee.update).toHaveBeenCalledTimes(1);
    expect(prisma.employee.update.mock.calls[0][0].data).toEqual({ phone: '1' });
  });

  it('a taken link writes nothing, not even the other fields', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockImplementation(({ where }: any) =>
      Promise.resolve(where.linkedUserId ? { id: 'e7' } : orgCard));
    prisma.user.findFirst.mockResolvedValue({ id: 'u5' });
    await expect(new EmployeeService(prisma).updateEmployee(admin, 'e1', { phone: '1', linkedUserId: 'u5' }))
      .rejects.toMatchObject({ code: 'hr_link_taken' });
    expect(prisma.employee.update).not.toHaveBeenCalled();
  });

  it('fields and a valid link are saved in one update', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockImplementation(({ where }: any) => Promise.resolve(where.linkedUserId ? null : orgCard));
    prisma.user.findFirst.mockResolvedValue({ id: 'u5' });
    await new EmployeeService(prisma).updateEmployee(admin, 'e1', { phone: '1', linkedUserId: 'u5' });
    expect(prisma.employee.update).toHaveBeenCalledTimes(1);
    expect(prisma.employee.update.mock.calls[0][0].data).toEqual({ phone: '1', linkedUserId: 'u5' });
  });
});

describe('getLinkSuggestion', () => {
  it('matches an active member by email, case-insensitive', async () => {
    const prisma = makePrisma();
    prisma.employee.findFirst.mockResolvedValue(orgCard);
    prisma.user.findFirst.mockResolvedValue({ id: 'u5', email: 'jan@x.pl', firstName: 'Jan', lastName: 'Nowak' });
    const s = await new EmployeeService(prisma).getLinkSuggestion(admin, 'e1');
    expect(s).toEqual({ userId: 'u5', email: 'jan@x.pl', name: 'Jan Nowak' });
    expect(prisma.user.findFirst.mock.calls[0][0].where).toMatchObject({
      organizationId: 'o1',
      orgMembershipStatus: 'active',
      email: { equals: 'JAN@x.pl', mode: 'insensitive' },
    });
  });

  it('is admin only', async () => {
    await expect(new EmployeeService(makePrisma()).getLinkSuggestion(member, 'e1'))
      .rejects.toBeInstanceOf(HrAdminOnlyError);
  });
});
