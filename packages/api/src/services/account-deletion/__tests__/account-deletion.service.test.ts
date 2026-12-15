jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { Prisma } from '@prisma/client';
import { AccountDeletionError, AccountDeletionService, type AccountDeletionDeps } from '../account-deletion.service';

const del = () => jest.fn().mockResolvedValue({ count: 0 });

function makePrisma() {
  const p: any = {
    user: { findUnique: jest.fn(), count: jest.fn().mockResolvedValue(0), update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    aIConversation: { deleteMany: del() },
    aIMemory: { deleteMany: del() },
    aIToolUsage: { deleteMany: del() },
    userApiCredentials: { deleteMany: del() },
    wFirmaCache: { deleteMany: del() },
    telegramLink: { deleteMany: del() },
    pushSubscription: { deleteMany: del() },
    userPromptShortcut: { deleteMany: del() },
    customReminder: { deleteMany: del() },
    aiBudgetConnection: { deleteMany: del(), findUnique: jest.fn().mockResolvedValue(null) },
    playAltBillingToken: { deleteMany: del() },
    kSeFInvoiceStatus: { deleteMany: del() },
    kSeFSession: { deleteMany: del() },
    kSeFCertificate: { deleteMany: del() },
    kSeFConfig: { deleteMany: del() },
    kSeFContractor: { deleteMany: del() },
    reminderStatus: { deleteMany: del() },
    reminderRuleOptOut: { deleteMany: del() },
    reminderHint: { deleteMany: del() },
    hrCheckState: { deleteMany: del() },
    financialStatement: { deleteMany: del() },
    employee: { deleteMany: del(), updateMany: del() },
    hrImport: { deleteMany: del() },
    organization: { delete: jest.fn().mockResolvedValue({}) },
    auditLog: { updateMany: del(), create: jest.fn().mockResolvedValue({}) },
  };
  p.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(p));
  return p;
}

const baseUser = {
  id: 'u1',
  email: 'Jan@Firma.pl',
  passwordHash: 'hash',
  deletedAt: null,
  organizationId: null,
  orgRole: 'member',
  orgMembershipStatus: 'active',
  stripeSubscriptionId: null,
};

function setup(user: Record<string, unknown> = {}, overrides: Partial<AccountDeletionDeps> = {}) {
  const prisma = makePrisma();
  prisma.user.findUnique.mockResolvedValue({ ...baseUser, ...user });
  const deps: AccountDeletionDeps = {
    prisma,
    cancelSubscriptionNow: jest.fn().mockResolvedValue(undefined),
    disconnectAiBudget: jest.fn().mockResolvedValue({ revokedRemotely: true, remote: 'revoked' }),
    revokeSessions: jest.fn().mockResolvedValue(undefined),
    comparePassword: jest.fn().mockResolvedValue(true),
    generateReferralCode: jest.fn().mockResolvedValue('abcd1234'),
    ...overrides,
  };
  return { prisma, deps, service: new AccountDeletionService(deps) };
}

async function expectCode(promise: Promise<unknown>, code: string, status: number) {
  const err = await promise.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(AccountDeletionError);
  expect((err as AccountDeletionError).code).toBe(code);
  expect((err as AccountDeletionError).status).toBe(status);
}

describe('AccountDeletionService', () => {
  it('refuses the only admin of an organization that still has active members', async () => {
    const { prisma, service, deps } = setup({ organizationId: 'o1', orgRole: 'admin' });
    prisma.user.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0); // other active members, other admins

    await expectCode(service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'x' }), 'org_admin_has_members', 409);
    expect(deps.cancelSubscriptionNow).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('lets an admin go when another active admin remains, keeping org-shared chats and org data', async () => {
    const { prisma, service } = setup({ organizationId: 'o1', orgRole: 'admin' });
    prisma.user.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);

    await service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'x' });

    expect(prisma.aIConversation.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', NOT: { isShared: true, organizationId: 'o1' } } });
    expect(prisma.organization.delete).not.toHaveBeenCalled();
    expect(prisma.employee.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.employee.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', organizationId: null } });
    expect(prisma.financialStatement.deleteMany).not.toHaveBeenCalledWith({ where: { scopeType: 'organization', scopeId: 'o1' } });
  });

  it('rejects a typed email that does not match', async () => {
    const { prisma, service } = setup();
    await expectCode(service.deleteAccount('u1', { confirmEmail: 'other@firma.pl', password: 'x' }), 'email_mismatch', 400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a wrong password and requires one for password accounts', async () => {
    const { service, prisma } = setup({}, { comparePassword: jest.fn().mockResolvedValue(false) });
    await expectCode(service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'bad' }), 'invalid_password', 403);
    await expectCode(service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl' }), 'password_required', 400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not ask an OAuth-only account for a password', async () => {
    const { service, deps } = setup({ passwordHash: null });
    await service.deleteAccount('u1', { confirmEmail: ' JAN@firma.pl ' });
    expect(deps.comparePassword).not.toHaveBeenCalled();
  });

  it('treats an already deleted account as not found', async () => {
    const { service } = setup({ deletedAt: new Date() });
    await expectCode(service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'x' }), 'not_found', 404);
  });

  it('happy path: cancels billing, disconnects AI Budget, purges personal data, anonymizes and revokes sessions', async () => {
    const { prisma, service, deps } = setup({ stripeSubscriptionId: 'sub_1' });
    prisma.aiBudgetConnection.findUnique.mockResolvedValue({ id: 'c1' });

    await service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'pw' });

    expect(deps.cancelSubscriptionNow).toHaveBeenCalledWith('sub_1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: expect.objectContaining({ stripeSubscriptionId: null, subscriptionPlan: 'free', subscriptionStatus: 'canceled' }),
    });
    expect(deps.disconnectAiBudget).toHaveBeenCalledWith('u1');

    for (const model of ['aIMemory', 'aIToolUsage', 'userApiCredentials', 'wFirmaCache', 'telegramLink', 'pushSubscription',
      'userPromptShortcut', 'customReminder', 'aiBudgetConnection', 'kSeFInvoiceStatus', 'kSeFSession', 'kSeFCertificate',
      'kSeFConfig', 'kSeFContractor']) {
      expect(prisma[model].deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    }
    expect(prisma.aIConversation.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    for (const model of ['reminderStatus', 'reminderRuleOptOut', 'reminderHint', 'hrCheckState', 'financialStatement']) {
      expect(prisma[model].deleteMany).toHaveBeenCalledWith({ where: { scopeType: 'user', scopeId: 'u1' } });
    }
    expect(prisma.employee.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', organizationId: null } });
    expect(prisma.hrImport.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', organizationId: null } });
    expect(prisma.employee.updateMany).toHaveBeenCalledWith({ where: { linkedUserId: 'u1' }, data: { linkedUserId: null } });
    expect(prisma.auditLog.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1' }, data: { changes: Prisma.DbNull, ip: null, userAgent: null } });

    const anonymize = prisma.user.update.mock.calls.map((c: any[]) => c[0]).find((a: any) => a.data.deletedAt);
    expect(anonymize.data).toMatchObject({
      firstName: null, lastName: null, passwordHash: null, googleId: null, githubId: null,
      wfirmaConfig: Prisma.DbNull, organizationId: null, referralCode: 'abcd1234',
    });
    expect(anonymize.data.email).toMatch(/^deleted-[0-9a-f-]{36}@deleted\.invalid$/);
    expect(anonymize.data.deletedAt).toBeInstanceOf(Date);

    const audit = prisma.auditLog.create.mock.calls[0][0];
    expect(audit).toEqual({ data: { userId: 'u1', action: 'user.account.selfDelete', entity: 'User', entityId: 'u1' } });
    expect(JSON.stringify(audit)).not.toContain('firma.pl');
    expect(deps.revokeSessions).toHaveBeenCalledWith('u1');
    expect(prisma.organization.delete).not.toHaveBeenCalled();
  });

  it('a Stripe failure aborts before any data is touched', async () => {
    const { prisma, service, deps } = setup(
      { stripeSubscriptionId: 'sub_1' },
      { cancelSubscriptionNow: jest.fn().mockRejectedValue(new Error('stripe down')) },
    );

    await expectCode(service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'pw' }), 'billing_cancel_failed', 502);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(deps.disconnectAiBudget).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(deps.revokeSessions).not.toHaveBeenCalled();
  });

  it('the last active member takes the organization down with its HR data, shared chats and statements', async () => {
    const { prisma, service } = setup({ organizationId: 'o1', orgRole: 'admin' });
    prisma.user.count.mockResolvedValueOnce(0);

    await service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'pw' });

    expect(prisma.financialStatement.deleteMany).toHaveBeenCalledWith({ where: { scopeType: 'organization', scopeId: 'o1' } });
    expect(prisma.hrCheckState.deleteMany).toHaveBeenCalledWith({ where: { scopeType: 'organization', scopeId: 'o1' } });
    expect(prisma.aIConversation.deleteMany).toHaveBeenCalledWith({ where: { organizationId: 'o1', isShared: true } });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'o1', id: { not: 'u1' } },
      data: { organizationId: null, orgRole: 'member', orgMembershipStatus: 'active' },
    });
    expect(prisma.organization.delete).toHaveBeenCalledWith({ where: { id: 'o1' } });
  });

  it('an AI Budget disconnect failure does not block deletion (the connection row is deleted anyway)', async () => {
    const { prisma, service } = setup({}, { disconnectAiBudget: jest.fn().mockRejectedValue(new Error('network')) });
    prisma.aiBudgetConnection.findUnique.mockResolvedValue({ id: 'c1' });

    await service.deleteAccount('u1', { confirmEmail: 'jan@firma.pl', password: 'pw' });
    expect(prisma.aiBudgetConnection.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });
});
