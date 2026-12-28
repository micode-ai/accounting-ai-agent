/**
 * HR wFirma import tools: list recent imports and confirm rows held for the admin.
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { getHRTranslations, Locale } from '../../../i18n';
import { hrAccessErrorText } from './hr-access-text';
import { HRService } from '../../hr';
import { formatImportList, formatImportResult } from '../../hr/wfirma-import/summary-text';
import { HrImportError } from '../../hr/wfirma-import/hr-import.service';

export function createListHrImportsTool(hrService: HRService, userId: string, locale: Locale): StructuredToolInterface {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async () => {
      try {
        return formatImportList(await hrService.listHrImports(userId), locale);
      } catch (error) {
        const accessText = hrAccessErrorText(error, locale);
        if (accessText) return accessText;
        logger.error('Failed to list HR imports', { error: (error as Error).message });
        return `Error: ${getHRTranslations(locale).errorFetch}`;
      }
    },
    {
      name: 'list_hr_imports',
      description:
        'List recent imports of wFirma HR files (employees, Umowy/contracts, Listy płac/payroll) with their counts and the rows waiting for confirmation (held people: unknown or ambiguous names, with row index and candidate employee ids). Use after the user sends a wFirma file or asks what was imported.',
      schema: z.object({}),
    },
  );
}

export function createConfirmHrImportTool(hrService: HRService, userId: string, locale: Locale): StructuredToolInterface {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async ({ importId, assign, create, skip }: {
      importId: string;
      assign?: { index: number; employeeId: string }[] | null;
      create?: number[] | null;
      skip?: number[] | null;
    }) => {
      try {
        const result = await hrService.confirmHrImport(userId, importId, {
          assign: assign ?? undefined,
          create: create ?? undefined,
          skip: skip ?? undefined,
        });
        return formatImportResult(result, locale);
      } catch (error) {
        const accessText = hrAccessErrorText(error, locale);
        if (accessText) return accessText;
        if (error instanceof HrImportError) return `Error: ${error.code}`;
        logger.error('Failed to confirm HR import', { error: (error as Error).message });
        return `Error: ${getHRTranslations(locale).errorFetch}`;
      }
    },
    {
      name: 'confirm_hr_import',
      description:
        'Apply rows of a wFirma HR import that wait for the admin (see list_hr_imports). For each held row index: assign it to an existing employee id, create a new employee for that person, or skip it. Only use choices the user stated; never guess between candidate employees.',
      schema: z.object({
        importId: z.string().uuid().describe('Import id from list_hr_imports'),
        assign: z.array(z.object({ index: z.number().int().min(0), employeeId: z.string().uuid() })).nullable().optional()
          .describe('Held row index → existing employee id'),
        create: z.array(z.number().int().min(0)).nullable().optional().describe('Held row indexes whose person should be added as a new employee'),
        skip: z.array(z.number().int().min(0)).nullable().optional().describe('Held row indexes to drop'),
      }),
    },
  );
}
