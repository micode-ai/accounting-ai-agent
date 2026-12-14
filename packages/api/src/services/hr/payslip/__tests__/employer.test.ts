import { PayslipService, PayslipError } from '../payslip.service';
import { buildHrAccess, HrAdminOnlyError } from '../../hr-access';

jest.mock('../../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const admin = buildHrAccess('u1', { type: 'organization', id: 'o1', isOrgAdmin: true });
const member = buildHrAccess('u2', { type: 'organization', id: 'o1', isOrgAdmin: false });
const personal = buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false });

function makePrisma(seed: { org?: unknown; user?: unknown; ksef?: unknown } = {}) {
  return {
    organization: {
      findUnique: jest.fn().mockResolvedValue(seed.org ?? { name: 'Firma Testowa', nip: '5260250274' }),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ name: 'Firma Testowa', nip: data.nip })),
    },
    user: { findUnique: jest.fn().mockResolvedValue(seed.user ?? { firstName: 'Jan', lastName: 'Testowy', email: 'jan@example.test' }) },
    kSeFConfig: { findUnique: jest.fn().mockResolvedValue(seed.ksef === undefined ? { ksefNip: '526-025-02-74' } : seed.ksef) },
  };
}
const svcOf = (p: ReturnType<typeof makePrisma>) => new PayslipService(p as never, () => new Date(2026, 11, 14));

describe('PayslipService employer', () => {
  it('org admin sees organization name and nip, editable', async () => {
    const p = makePrisma();
    await expect(svcOf(p).getEmployer(admin)).resolves.toEqual({ name: 'Firma Testowa', nip: '5260250274', nipInvalid: false, editable: true });
    expect(p.organization.findUnique.mock.calls[0][0].where).toEqual({ id: 'o1' });
  });

  it('org member sees it read-only', async () => {
    await expect(svcOf(makePrisma()).getEmployer(member)).resolves.toEqual({ name: 'Firma Testowa', nip: '5260250274', nipInvalid: false, editable: false });
  });

  it('personal owner gets own name and KSeF NIP, not editable', async () => {
    const p = makePrisma();
    await expect(svcOf(p).getEmployer(personal)).resolves.toEqual({ name: 'Jan Testowy', nip: '5260250274', nipInvalid: false, editable: false });
    expect(p.kSeFConfig.findUnique.mock.calls[0][0].where).toEqual({ userId: 'u1' });
    await expect(svcOf(makePrisma({ ksef: { ksefNip: '1234567890' } })).getEmployer(personal)).resolves.toMatchObject({ nip: null });
    await expect(svcOf(makePrisma({ ksef: null })).getEmployer(personal)).resolves.toMatchObject({ nip: null });
  });

  it('personal owner without a name falls back to e-mail', async () => {
    const p = makePrisma({ user: { firstName: null, lastName: null, email: 'jan@example.test' } });
    await expect(svcOf(p).getEmployer(personal)).resolves.toMatchObject({ name: 'jan@example.test' });
  });

  it('admin saves normalized nip', async () => {
    const p = makePrisma();
    await expect(svcOf(p).setEmployerNip(admin, '526 025 02 74')).resolves.toEqual({ name: 'Firma Testowa', nip: '5260250274', nipInvalid: false, editable: true });
    expect(p.organization.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'o1' }, data: { nip: '5260250274' } }));
    await svcOf(p).setEmployerNip(admin, null);
    expect(p.organization.update.mock.calls[1][0].data).toEqual({ nip: null });
  });

  it('invalid nip rejected', async () => {
    const p = makePrisma();
    await expect(svcOf(p).setEmployerNip(admin, '5260250275')).rejects.toMatchObject({ code: 'hr_invalid_nip' });
    await expect(svcOf(p).setEmployerNip(admin, '5260250275')).rejects.toBeInstanceOf(PayslipError);
    expect(p.organization.update).not.toHaveBeenCalled();
  });

  it('member cannot set nip', async () => {
    await expect(svcOf(makePrisma()).setEmployerNip(member, '5260250274')).rejects.toBeInstanceOf(HrAdminOnlyError);
  });

  it('personal owner cannot set nip', async () => {
    await expect(svcOf(makePrisma()).setEmployerNip(personal, '5260250274')).rejects.toMatchObject({ code: 'hr_employer_personal' });
  });

  it('employerFor uses the record owner, not the caller', async () => {
    const p = makePrisma();
    await expect(svcOf(p).employerFor({ organizationId: 'o1', userId: 'u2' })).resolves.toEqual({ name: 'Firma Testowa', nip: '5260250274' });
    expect(p.organization.findUnique.mock.calls[0][0].where).toEqual({ id: 'o1' });
    await svcOf(p).employerFor({ organizationId: null, userId: 'u2' });
    expect(p.user.findUnique.mock.calls[0][0].where).toEqual({ id: 'u2' });
    expect(p.kSeFConfig.findUnique.mock.calls[0][0].where).toEqual({ userId: 'u2' });
  });

  it('an invalid stored KSeF NIP is flagged, not printed', async () => {
    await expect(svcOf(makePrisma({ ksef: { ksefNip: '1234567890' } })).getEmployer(personal)).resolves.toEqual({ name: 'Jan Testowy', nip: null, nipInvalid: true, editable: false });
    await expect(svcOf(makePrisma({ ksef: null })).getEmployer(personal)).resolves.toMatchObject({ nipInvalid: false });
  });
});
