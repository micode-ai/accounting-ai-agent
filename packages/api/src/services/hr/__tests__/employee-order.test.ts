import { EmployeeService } from '../employee.service';
import { buildHrAccess } from '../hr-access';

it('employees are ordered with an id tiebreaker, so paging never repeats or skips a row', async () => {
  const prisma = { employee: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) } } as any;
  await new EmployeeService(prisma).getEmployees(buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false }), {} as any);
  expect(prisma.employee.findMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
});
