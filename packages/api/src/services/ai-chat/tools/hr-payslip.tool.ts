/**
 * "Send me my payslip": resolves which payslip(s) the user means and attaches references (record ids and
 * periods only) to the answer through a per-run collector. The web shows download buttons for them, the
 * Telegram bot sends the PDFs in a private chat. The tool text never carries amounts.
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { getHRTranslations, Locale } from '../../../i18n';
import { hrAccessErrorText } from './hr-access-text';
import type { HRService } from '../../hr';
import type { PayslipAttachment, PayslipLookup } from '../../hr/payslip/lookup';

export const PAYSLIP_TOOL_NAME = 'get_payslip';

/** Attachments of one agent run; repeated tool calls add each payslip once. */
export class PayslipCollector {
  private readonly items = new Map<string, PayslipAttachment>();

  add(attachment: PayslipAttachment): void {
    const key = attachment.kind === 'record' ? `record:${attachment.recordId}` : `month:${attachment.period}`;
    if (!this.items.has(key)) this.items.set(key, attachment);
  }

  list(): PayslipAttachment[] {
    return [...this.items.values()];
  }
}

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);

function lookupText(result: PayslipLookup, locale: Locale): string {
  const hr = getHRTranslations(locale);
  const t = hr.payslipChat;
  switch (result.status) {
    case 'ok':
      if (result.attachments.some(a => a.kind === 'month')) return fill(t.month, { period: result.period });
      return result.employeeName
        ? fill(t.named, { name: result.employeeName, period: result.period })
        : fill(t.own, { period: result.period });
    case 'no_linked_card':
      return result.canAskOthers ? t.noLinkedCardAdmin : t.noLinkedCard;
    case 'not_found':
      return t.notFound;
    case 'ambiguous':
      if (result.candidates.length === 1) return fill(t.suggest, { name: result.candidates[0].name });
      return fill(t.ambiguous, {
        names: result.candidates.map(c => (c.former ? `${c.name} (${t.former})` : c.name)).join(', '),
      });
    case 'no_record':
      return result.latestPeriod
        ? fill(t.noRecordLatest, { period: result.period, latest: result.latestPeriod })
        : fill(t.noRecord, { period: result.period });
    case 'admin_only':
      return hr.adminOnly;
    case 'empty_month':
      return fill(t.emptyMonth, { period: result.period });
  }
}

export function createGetPayslipTool(
  hr: Pick<HRService, 'findPayslips'>,
  userId: string,
  locale: Locale,
  opts: { audiencePrivate: boolean; collector: PayslipCollector },
): StructuredToolInterface {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async (input: { employee?: string | null; period?: string | null; wholeMonth?: boolean | null }) => {
      // Outside a private chat everyone in it reads the answer: nothing is looked up, nobody is named.
      if (!opts.audiencePrivate) return getHRTranslations(locale).payslipChat.privateOnly;
      try {
        const result = await hr.findPayslips(userId, {
          employee: input.employee ?? undefined,
          period: input.period ?? undefined,
          wholeMonth: input.wholeMonth ?? undefined,
        });
        if (result.status === 'ok') result.attachments.forEach(a => opts.collector.add(a));
        logger.info('Payslip tool', { status: result.status, attachments: result.status === 'ok' ? result.attachments.length : 0 });
        return lookupText(result, locale);
      } catch (error) {
        const accessText = hrAccessErrorText(error, locale);
        if (accessText) return accessText;
        logger.error('Failed to find payslips', { error: (error as Error).name });
        return `Error: ${getHRTranslations(locale).errorFetch}`;
      }
    },
    {
      name: PAYSLIP_TOOL_NAME,
      description:
        "Send a payslip (pasek wynagrodzeń) as a PDF file. Without arguments: the user's own payslip, latest month. " +
        'An admin may name an employee or ask for all payslips of a month (wholeMonth). The app attaches the file ' +
        'itself: never repeat or invent any amounts, just relay the tool text.',
      schema: z.object({
        employee: z.string().max(120).nullable().optional()
          .describe('Employee name as written in the HR card (Latin/Polish letters, nominative), only when the user asks for someone else\'s payslip'),
        period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional().describe('Month YYYY-MM; omit for the latest'),
        wholeMonth: z.boolean().nullable().optional().describe('All payslips of the month in one PDF (admin only)'),
      }),
    },
  );
}
