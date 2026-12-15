import { prisma } from '../../lib/prisma';
import { authService } from '../auth.service';
import { subscriptionService } from '../subscription.instance';
import { referralService } from '../referral.instance';
import { aiBudget } from '../ai-budget/ai-budget.instance';
import { AccountDeletionService } from './account-deletion.service';

export const accountDeletionService = new AccountDeletionService({
  prisma,
  cancelSubscriptionNow: (subscriptionId) => subscriptionService.cancelSubscriptionImmediately(subscriptionId),
  disconnectAiBudget: aiBudget ? (userId) => aiBudget!.oauth.disconnect(userId) : null,
  revokeSessions: (userId) => authService.logout(userId),
  comparePassword: (password, hash) => authService.comparePassword(password, hash),
  generateReferralCode: () => referralService.generateReferralCode(),
});
