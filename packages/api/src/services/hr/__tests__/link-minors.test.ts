import { Prisma } from '@prisma/client';
import { EmployeeService } from '../employee.service';
import { buildHrAccess, HrLinkError } from '../hr-access';

const solo = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });
const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const orgCard = { id: 'e1', userId: 'u1', organizationId: 'o1', linkedUserId: null, email: 'jan@x.pl', deletedAt: null };
const personalCard = { ...orgCard, organizationId: null };

function prismaWith(card: unknown, over: Record<string, unknown> = {}) {
  return {
    employee: {
      findFirst: jest.fn().mockResolvedValueOnce(card).mockResolvedValue(null),
      update: jest.fn(),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'u2' }) },
    ...over,
  } as any;
}

const p2002 = () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'x' });

describe('employee linking — old minors', () => {
  it('a user without an organization is told so, not "admin only"', async () => {
    const svc = new EmployeeService(prismaWith(personalCard));
    await expect(svc.findOrgMemberByEmail(solo, 'jan@x.pl')).rejects.toEqual(new HrLinkError('hr_no_organization'));
    await expect(new EmployeeService(prismaWith(personalCard)).getLinkSuggestion(solo, 'e1'))
      .rejects.toEqual(new HrLinkError('hr_no_organization'));
    await expect(new EmployeeService(prismaWith(personalCard)).linkEmployee(solo, 'e1', 'u2'))
      .rejects.toEqual(new HrLinkError('hr_no_organization'));
  });

  it('a concurrent link that hits the unique index is "already linked"', async () => {
    const prisma = prismaWith(orgCard);
    prisma.employee.update.mockRejectedValue(p2002());
    await expect(new EmployeeService(prisma).linkEmployee(admin, 'e1', 'u2')).rejects.toEqual(new HrLinkError('hr_link_taken'));
  });

  it('a concurrent link through the card update is "already linked" too', async () => {
    const prisma = prismaWith(orgCard);
    prisma.employee.update.mockRejectedValue(p2002());
    await expect(new EmployeeService(prisma).updateEmployee(admin, 'e1', { linkedUserId: 'u2' } as any))
      .rejects.toEqual(new HrLinkError('hr_link_taken'));
  });
});

describe('chat text for linking without an organization', () => {
  it('says an organization is needed', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { hrAccessErrorText } = require('../../ai-chat/tools/hr-access-text');
    expect(hrAccessErrorText(new HrLinkError('hr_no_organization'), 'en')).toMatch(/needs an organization/);
  });
});
