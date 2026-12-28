/**
 * HR payroll checks tool: what needs the admin's attention in payroll (read-only, admin only).
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { getHRTranslations, Locale } from '../../../i18n';
import { hrAccessErrorText } from './hr-access-text';
import type { HRService } from '../../hr';
import { formatChecksForChat } from '../../hr/checks/text';

export function createListHrChecksTool(hrService: HRService, userId: string, locale: Locale): StructuredToolInterface {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async () => {
      try {
        return formatChecksForChat(await hrService.listHrChecks(userId), locale);
      } catch (error) {
        const accessText = hrAccessErrorText(error, locale);
        if (accessText) return accessText;
        logger.error('Failed to list HR checks', { error: (error as Error).name });
        return `Error: ${getHRTranslations(locale).errorFetch}`;
      }
    },
    {
      name: 'list_hr_checks',
      description:
        "List HR payroll checks that need the admin's attention (reconciliation with wFirma, missing month, unknown person, gross jump, unpaid after the 10th, re-imported changed amounts). Use when the user asks whether payroll is OK or what needs checking. Admin only.",
      schema: z.object({}),
    },
  );
}
