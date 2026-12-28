import { findPayslips } from '../lookup';
import { buildHrAccess } from '../../hr-access';

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });

type Emp = { id: string; firstName: string; lastName: string; userId: string | null; organizationId: string | null; linkedUserId: string | null; deletedAt: Date | null };
type Rec = { id: string; employeeId: string; period: string; createdAt: Date };

const emp = (id: string, firstName: string, lastName: string, o: Partial<Emp> = {}): Emp =>
  ({ id, firstName, lastName, userId: 'u1', organizationId: 'o1', linkedUserId: null, deletedAt: null, ...o });
const rec = (id: string, employeeId: string, period: string, day = 1): Rec => ({ id, employeeId, period, createdAt: new Date(2026, 0, day) });

function fakePrisma(employees: Emp[], records: Rec[]) {
  const byPeriodDesc = (a: Rec, b: Rec) => b.period.localeCompare(a.period) || a.createdAt.getTime() - b.createdAt.getTime();
  return {
    employee: { findMany: jest.fn(async () => employees) },
    payrollRecord: {
      findMany: jest.fn(async ({ where }: { where: { employeeId: string | { in: string[] }; period?: string } }) => {
        const ids = typeof where.employeeId === 'string' ? [where.employeeId] : where.employeeId.in;
        return records.filter(r => ids.includes(r.employeeId) && (!where.period || r.period === where.period)).sort(byPeriodDesc);
      }),
      findFirst: jest.fn(async ({ where }: { where: { period?: string } }) =>
        records.filter(r => !where.period || r.period === where.period).sort(byPeriodDesc)[0] ?? null),
    },
  };
}
const now = () => new Date(Date.UTC(2026, 11, 15, 12));
const run = (p: ReturnType<typeof fakePrisma>, access = admin, q = {}) => findPayslips(p as never, access, q, now);

describe('findPayslips', () => {
  it('own card: the latest period with a record', async () => {
    const p = fakePrisma([emp('e1', 'Jan', 'Kowalski', { linkedUserId: 'u1' })], [rec('r1', 'e1', '2026-10'), rec('r2', 'e1', '2026-11')]);
    expect(await run(p)).toEqual({ status: 'ok', employeeName: null, period: '2026-11', attachments: [{ kind: 'record', recordId: 'r2', period: '2026-11' }] });
  });

  it('cards come only from visibleHistoryWhere (the fake returns them as given, so scoping rests on this where)', async () => {
    const p = fakePrisma([emp('e1', 'Jan', 'Kowalski', { linkedUserId: 'u1' })], []);
    await run(p);
    expect(p.employee.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: admin.visibleHistoryWhere }));
  });

  it('no linked card', async () => {
    expect(await run(fakePrisma([emp('e1', 'Jan', 'Kowalski')], []))).toEqual({ status: 'no_linked_card', canAskOthers: true });
    expect(await run(fakePrisma([], []), member)).toEqual({ status: 'no_linked_card', canAskOthers: false });
  });

  it('own payslips are looked up across live and former linked cards (a recreated card)', async () => {
    const cards = [emp('old', 'Jan', 'Kowalski', { linkedUserId: 'u1', deletedAt: new Date(2025, 0, 1) }), emp('e1', 'Jan', 'Kowalski', { linkedUserId: 'u1' })];
    const recs = [rec('r1', 'e1', '2026-11'), rec('r0', 'old', '2026-03')];
    expect(await run(fakePrisma(cards, recs))).toMatchObject({ status: 'ok', period: '2026-11', attachments: [{ recordId: 'r1' }] });
    expect(await run(fakePrisma(cards, recs), admin, { period: '2026-03' })).toMatchObject({ status: 'ok', attachments: [{ recordId: 'r0' }] });
  });

  it('a member naming themselves gets their own payslip', async () => {
    const p = fakePrisma([emp('e7', 'Anna', 'Nowak', { linkedUserId: 'u2' })], [rec('r7', 'e7', '2026-11')]);
    expect(await run(p, member, { employee: 'Anna Nowak' })).toEqual({
      status: 'ok', employeeName: null, period: '2026-11', attachments: [{ kind: 'record', recordId: 'r7', period: '2026-11' }],
    });
  });

  it('a word is a whole name part: "anna" is not "Joanna"', async () => {
    expect(await run(fakePrisma([emp('j', 'Joanna', 'Lis')], []), admin, { employee: 'Anna' })).toEqual({ status: 'not_found' });
  });

  it('a partial word is asked back, never attached: "Nowak" vs "Nowakowska"', async () => {
    const p = fakePrisma([emp('n', 'Anna', 'Nowakowska')], [rec('r', 'n', '2026-11')]);
    expect(await run(p, admin, { employee: 'Anna Nowak' })).toEqual({ status: 'ambiguous', candidates: [{ name: 'Anna Nowakowska', former: false }] });
  });

  it('whole words win over partial ones', async () => {
    const p = fakePrisma([emp('a', 'Anna', 'Nowak'), emp('b', 'Anna', 'Nowakowska')], [rec('r', 'a', '2026-11')]);
    expect(await run(p, admin, { employee: 'Anna Nowak' })).toMatchObject({ status: 'ok', employeeName: 'Anna Nowak' });
  });

  it('a name with wholeMonth: the named person, not the month bundle', async () => {
    const p = fakePrisma([emp('a', 'Anna', 'Nowak')], [rec('r', 'a', '2026-11')]);
    expect(await run(p, admin, { employee: 'Anna', wholeMonth: true })).toMatchObject({ status: 'ok', employeeName: 'Anna Nowak' });
  });

  it('a member naming an org colleague gets not found', async () => {
    const p = fakePrisma([emp('e9', 'Anna', 'Nowak', { userId: 'u1' })], [rec('r9', 'e9', '2026-11')]);
    expect(await run(p, member, { employee: 'Anna Nowak' })).toEqual({ status: 'not_found' });
  });

  it('a member may name their own personal staff', async () => {
    const p = fakePrisma([emp('e5', 'Ola', 'Lis', { userId: 'u2', organizationId: null })], [rec('r5', 'e5', '2026-11')]);
    expect(await run(p, member, { employee: 'Ola' })).toMatchObject({ status: 'ok', employeeName: 'Ola Lis' });
  });

  it('an admin naming an org card', async () => {
    const p = fakePrisma([emp('e2', 'Anna', 'Nowak')], [rec('r2', 'e2', '2026-11')]);
    expect(await run(p, admin, { employee: 'anna' })).toEqual({
      status: 'ok', employeeName: 'Anna Nowak', period: '2026-11', attachments: [{ kind: 'record', recordId: 'r2', period: '2026-11' }],
    });
  });

  it('matches without Polish letters and case', async () => {
    const p = fakePrisma([emp('e3', 'Łukasz', 'Żółć')], [rec('r3', 'e3', '2026-11')]);
    expect(await run(p, admin, { employee: 'lukasz zolc' })).toMatchObject({ status: 'ok', employeeName: 'Łukasz Żółć' });
  });

  it('two matches are asked back, the former one marked', async () => {
    const p = fakePrisma([emp('a', 'Anna', 'Nowak'), emp('b', 'Anna', 'Lis', { deletedAt: new Date(2026, 0, 1) })], []);
    expect(await run(p, admin, { employee: 'Anna' })).toEqual({
      status: 'ambiguous', candidates: [{ name: 'Anna Nowak', former: false }, { name: 'Anna Lis', former: true }],
    });
  });

  it('an exact full name breaks the tie', async () => {
    const p = fakePrisma([emp('a', 'Anna', 'Nowak'), emp('b', 'Anna', 'Nowakowska')], [rec('r', 'a', '2026-11')]);
    expect(await run(p, admin, { employee: 'Nowak Anna' })).toMatchObject({ status: 'ok', employeeName: 'Anna Nowak' });
  });

  it('a former employee is found', async () => {
    const p = fakePrisma([emp('a', 'Anna', 'Nowak', { deletedAt: new Date(2026, 5, 1) })], [rec('r', 'a', '2026-03')]);
    expect(await run(p, admin, { employee: 'Anna', period: '2026-03' })).toMatchObject({ status: 'ok', period: '2026-03' });
  });

  it('no name match', async () => {
    expect(await run(fakePrisma([emp('a', 'Anna', 'Nowak')], []), admin, { employee: 'Piotr' })).toEqual({ status: 'not_found' });
  });

  it('a period without a record names the latest one', async () => {
    const p = fakePrisma([emp('e1', 'Jan', 'K', { linkedUserId: 'u1' })], [rec('r1', 'e1', '2026-10')]);
    expect(await run(p, admin, { period: '2026-11' })).toEqual({ status: 'no_record', period: '2026-11', latestPeriod: '2026-10' });
  });

  it('a card without any record: current Warsaw month, no latest', async () => {
    const p = fakePrisma([emp('e1', 'Jan', 'K', { linkedUserId: 'u1' })], []);
    expect(await run(p)).toEqual({ status: 'no_record', period: '2026-12', latestPeriod: null });
  });

  it('two records in a month give two attachments in creation order', async () => {
    const p = fakePrisma([emp('e1', 'Jan', 'K', { linkedUserId: 'u1' })], [rec('b', 'e1', '2026-11', 2), rec('a', 'e1', '2026-11', 1)]);
    expect((await run(p)) as { attachments: unknown[] }).toMatchObject({ attachments: [{ recordId: 'a' }, { recordId: 'b' }] });
  });

  it('whole month: a member is refused', async () => {
    expect(await run(fakePrisma([], []), member, { wholeMonth: true })).toEqual({ status: 'admin_only' });
  });

  it('whole month: the latest month in historyWhere', async () => {
    const p = fakePrisma([], [rec('r', 'x', '2026-11')]);
    expect(await run(p, admin, { wholeMonth: true })).toEqual({ status: 'ok', employeeName: null, period: '2026-11', attachments: [{ kind: 'month', period: '2026-11' }] });
    expect(p.payrollRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { employee: admin.historyWhere } }));
  });

  it('whole month: an empty month', async () => {
    expect(await run(fakePrisma([], []), admin, { wholeMonth: true, period: '2026-05' })).toEqual({ status: 'empty_month', period: '2026-05' });
  });
});
