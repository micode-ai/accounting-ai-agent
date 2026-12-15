import crypto from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { logger } from '../../utils/logger';

/**
 * Self-service account deletion (Google Play requirement): anonymize the User row and purge personal data.
 *
 * The User row is never hard-deleted: referrals, audit entries, Stripe billing and org-shared rows keep
 * pointing at it. See docs/ACCOUNT_DELETION.md for what is deleted, what stays and why.
 */

export type AccountDeletionErrorCode =
  | 'not_found'
  | 'email_mismatch'
  | 'password_required'
  | 'invalid_password'
  | 'org_admin_has_members'
  | 'billing_cancel_failed';

const STATUS_BY_CODE: Record<AccountDeletionErrorCode, number> = {
  not_found: 404,
  email_mismatch: 400,
  password_required: 400,
  invalid_password: 403,
  org_admin_has_members: 409,
  billing_cancel_failed: 502,
};

export class AccountDeletionError extends Error {
  readonly status: number;
  constructor(public readonly code: AccountDeletionErrorCode) {
    super(code);
    this.name = 'AccountDeletionError';
    this.status = STATUS_BY_CODE[code];
  }
}

export interface DeleteAccountInput {
  confirmEmail: string;
  password?: string;
}

export interface AccountDeletionDeps {
  prisma: PrismaClient;
  /** Cancels a Stripe subscription immediately (no further charges). Throws when Stripe refuses or is unreachable. */
  cancelSubscriptionNow: (subscriptionId: string) => Promise<void>;
  /** AI Budget disconnect (revokes the grant, clears mirror, tokens and caches); null when the integration is off. */
  disconnectAiBudget: ((userId: string) => Promise<unknown>) | null;
  /** Drops the stored refresh token(s); access tokens are rejected by the auth middleware once deletedAt is set. */
  revokeSessions: (userId: string) => Promise<void>;
  comparePassword: (password: string, hash: string) => Promise<boolean>;
  generateReferralCode: () => Promise<string>;
}

/** Large accounts cascade into many tables: more than the 5 s interactive-transaction default. */
const TX_TIMEOUT_MS = 30_000;

export class AccountDeletionService {
  constructor(private readonly deps: AccountDeletionDeps) {}

  async deleteAccount(userId: string, input: DeleteAccountInput): Promise<void> {
    const { prisma } = this.deps;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        deletedAt: true,
        organizationId: true,
        orgRole: true,
        orgMembershipStatus: true,
        stripeSubscriptionId: true,
      },
    });
    if (!user || user.deletedAt) throw new AccountDeletionError('not_found');

    if (normalizeEmail(input.confirmEmail) !== normalizeEmail(user.email)) {
      throw new AccountDeletionError('email_mismatch');
    }
    if (user.passwordHash) {
      if (!input.password) throw new AccountDeletionError('password_required');
      const ok = await this.deps.comparePassword(input.password, user.passwordHash);
      if (!ok) throw new AccountDeletionError('invalid_password');
    }

    // Organization: an admin may not leave members without an admin. Pending/rejected requests are just dropped.
    const activeOrgId = user.organizationId && user.orgMembershipStatus === 'active' ? user.organizationId : null;
    let lastActiveMember = false;
    if (activeOrgId) {
      const othersActive = await prisma.user.count({
        where: { organizationId: activeOrgId, orgMembershipStatus: 'active', deletedAt: null, id: { not: userId } },
      });
      lastActiveMember = othersActive === 0;
      if (user.orgRole === 'admin' && othersActive > 0) {
        const otherAdmins = await prisma.user.count({
          where: { organizationId: activeOrgId, orgRole: 'admin', orgMembershipStatus: 'active', deletedAt: null, id: { not: userId } },
        });
        if (otherAdmins === 0) throw new AccountDeletionError('org_admin_has_members');
      }
    }

    // Billing first: an account we cannot stop charging is never deleted (the user could no longer log in
    // to manage the subscription). Persisted immediately so a retry after a later failure does not cancel twice.
    if (user.stripeSubscriptionId) {
      try {
        await this.deps.cancelSubscriptionNow(user.stripeSubscriptionId);
      } catch (err) {
        logger.error('Account deletion aborted: Stripe subscription could not be cancelled', {
          userId,
          error: (err as Error)?.message ?? 'unknown',
        });
        throw new AccountDeletionError('billing_cancel_failed');
      }
      await prisma.user.update({
        where: { id: userId },
        data: { stripeSubscriptionId: null, subscriptionPlan: 'free', subscriptionStatus: 'canceled', cancelAtPeriodEnd: false, subscriptionEndDate: null },
      });
    }

    // AI Budget: revoke the grant remotely (allowed on a user disconnect) and clear the mirror and caches.
    // A failed remote revoke is logged inside disconnect and the local tokens are cleared anyway.
    if (this.deps.disconnectAiBudget) {
      const conn = await prisma.aiBudgetConnection.findUnique({ where: { userId }, select: { id: true } });
      if (conn) {
        try {
          await this.deps.disconnectAiBudget(userId);
        } catch (err) {
          // The connection row (tokens included) is deleted in the transaction below regardless.
          logger.warn('AI Budget disconnect during account deletion failed', { userId, error: (err as Error)?.name ?? 'unknown' });
        }
      }
    }

    const referralCode = await this.deps.generateReferralCode();
    const anonymizedEmail = `deleted-${crypto.randomUUID()}@deleted.invalid`;

    await prisma.$transaction(async (tx) => {
      // Conversations: org-shared chats stay with the organization while somebody can still read them.
      if (activeOrgId && !lastActiveMember) {
        await tx.aIConversation.deleteMany({ where: { userId, NOT: { isShared: true, organizationId: activeOrgId } } });
      } else {
        await tx.aIConversation.deleteMany({ where: { userId } });
      }

      await tx.aIMemory.deleteMany({ where: { userId } });
      await tx.aIToolUsage.deleteMany({ where: { userId } });
      await tx.userApiCredentials.deleteMany({ where: { userId } });
      await tx.wFirmaCache.deleteMany({ where: { userId } });
      await tx.telegramLink.deleteMany({ where: { userId } });
      await tx.pushSubscription.deleteMany({ where: { userId } });
      await tx.userPromptShortcut.deleteMany({ where: { userId } });
      await tx.customReminder.deleteMany({ where: { userId } });
      await tx.aiBudgetConnection.deleteMany({ where: { userId } }); // cascades accounts, mirror, dismissals
      // Play alternative billing tokens (Google externalTransactionToken per checkout). A token whose first
      // payment is not reported to Google yet stays until it is (the report job then deletes it); the
      // PlayExternalTransaction rows are financial records and stay (tokenId is set null by the FK).
      await tx.playAltBillingToken.deleteMany({
        where: { userId, transactions: { none: { status: { not: 'reported' } } } },
      });

      // KSeF rows are per user (token, certificates, sessions, statuses/UPO, local contractors).
      await tx.kSeFInvoiceStatus.deleteMany({ where: { userId } });
      await tx.kSeFSession.deleteMany({ where: { userId } });
      await tx.kSeFCertificate.deleteMany({ where: { userId } });
      await tx.kSeFConfig.deleteMany({ where: { userId } });
      await tx.kSeFContractor.deleteMany({ where: { userId } });

      // Personal scope (no FK to the user).
      const userScope = { scopeType: 'user' as const, scopeId: userId };
      await tx.reminderStatus.deleteMany({ where: userScope });
      await tx.reminderRuleOptOut.deleteMany({ where: userScope });
      await tx.reminderHint.deleteMany({ where: userScope });
      await tx.hrCheckState.deleteMany({ where: userScope });
      await tx.financialStatement.deleteMany({ where: userScope });

      // Personal HR records (contracts, payroll, absences cascade). Org HR records stay with the org.
      await tx.employee.deleteMany({ where: { userId, organizationId: null } });
      await tx.hrImport.deleteMany({ where: { userId, organizationId: null } });
      // HR cards in any organization linked to this login are unlinked, not deleted.
      await tx.employee.updateMany({ where: { linkedUserId: userId }, data: { linkedUserId: null } });

      // The last active member leaving: nobody can read the organization's data any more, and an orphaned
      // organization can be claimed by name. Same rule as leaveOrganization / admin hard delete: an emptied
      // organization never keeps salary data, shared chats or statements, so the organization goes entirely.
      if (activeOrgId && lastActiveMember) {
        const orgScope = { scopeType: 'organization' as const, scopeId: activeOrgId };
        await tx.reminderStatus.deleteMany({ where: orgScope });
        await tx.reminderRuleOptOut.deleteMany({ where: orgScope });
        await tx.reminderHint.deleteMany({ where: orgScope });
        await tx.hrCheckState.deleteMany({ where: orgScope });
        await tx.financialStatement.deleteMany({ where: orgScope });
        // Conversations of former members are SET NULL by the FK: drop the shared ones explicitly.
        await tx.aIConversation.deleteMany({ where: { organizationId: activeOrgId, isShared: true } });
        // Pending/rejected requests to this organization are released like a withdrawn request.
        await tx.user.updateMany({
          where: { organizationId: activeOrgId, id: { not: userId } },
          data: { organizationId: null, orgRole: 'member', orgMembershipStatus: 'active' },
        });
        await tx.user.update({ where: { id: userId }, data: { organizationId: null } });
        // Cascades employees (+ contracts, payroll, absences), HR imports and org prompt shortcuts.
        await tx.organization.delete({ where: { id: activeOrgId } });
      }

      // Audit trail of this user: keep action/entity/time, drop request bodies, IPs and user agents.
      await tx.auditLog.updateMany({
        where: { userId },
        data: { changes: Prisma.DbNull, ip: null, userAgent: null },
      });

      await tx.user.update({
        where: { id: userId },
        data: {
          email: anonymizedEmail,
          firstName: null,
          lastName: null,
          passwordHash: null,
          googleId: null,
          githubId: null,
          wfirmaConfig: Prisma.DbNull,
          organizationId: null,
          orgRole: 'member',
          orgMembershipStatus: 'active',
          referralCode,
          referredByCode: null,
          useOwnLLMKey: false,
          pushRemindersEnabled: false,
          deletedAt: new Date(),
        },
      });

      // No personal data: the anonymized row id and the action only.
      await tx.auditLog.create({ data: { userId, action: 'user.account.selfDelete', entity: 'User', entityId: userId } });
    }, { timeout: TX_TIMEOUT_MS });

    try {
      await this.deps.revokeSessions(userId);
    } catch (err) {
      // Not fatal: the auth middleware and refresh both reject a user with deletedAt set.
      logger.warn('Refresh token could not be revoked after account deletion', { userId, error: (err as Error)?.message ?? 'unknown' });
    }

    logger.info('Account deleted (anonymized)', { userId, orgDeleted: Boolean(activeOrgId && lastActiveMember) });
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
