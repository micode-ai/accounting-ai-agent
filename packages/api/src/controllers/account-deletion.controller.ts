import { Request, Response } from 'express';
import { z } from 'zod';
import { accountDeletionService } from '../services/account-deletion/account-deletion.instance';
import { AccountDeletionError } from '../services/account-deletion/account-deletion.service';
import { logger } from '../utils/logger';

export const deleteAccountSchema = z.object({
  confirmEmail: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(256).optional(),
});

/**
 * DELETE /api/users/me
 * Self-service account deletion: anonymizes the user and purges personal data.
 */
export async function deleteMyAccount(req: Request, res: Response): Promise<void> {
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }
  const parsed = deleteAccountSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    // No details: they would echo the typed email / password back into logs and responses.
    res.status(400).json({ success: false, error: 'validation_error' });
    return;
  }
  try {
    await accountDeletionService.deleteAccount(userId, parsed.data);
    res.status(200).json({ success: true });
  } catch (error) {
    if (error instanceof AccountDeletionError) {
      res.status(error.status).json({ success: false, error: error.code });
      return;
    }
    logger.error('Account deletion failed', { userId, error: (error as Error)?.message ?? 'unknown' });
    res.status(500).json({ success: false, error: 'deletion_failed' });
  }
}
