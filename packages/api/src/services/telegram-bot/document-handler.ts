import { logger } from '../../utils/logger';
import { getFinancialStatementTranslations, getHRTranslations } from '../../i18n';
import { resolveLocale } from './locale';
import { convertToTelegramMarkdown, splitMessage } from './markdown-converter';
import { HrAdminOnlyError } from '../hr/hr-access';
import { HrFileError } from '../hr/wfirma-import/types';
import type { ImportResult } from '../hr/wfirma-import/hr-import.service';
import { formatImportResult } from '../hr/wfirma-import/summary-text';
import { StatementParseError } from '../financial-statements/statement.types';
import { StatementAccessError } from '../financial-statements/financial-statement.service';

const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPTED = ['.xlsx', '.csv', '.xml'];

type LinkedAccount = { id: string; userId: string; activeConversationId: string | null };

export interface DocumentHandlerDeps {
  importHrFile(userId: string, buffer: Buffer, fileName: string): Promise<ImportResult>;
  uploadStatement(userId: string, buffer: Buffer, fileName: string): Promise<{ periodFrom: string; periodTo: string }>;
  download?(url: string): Promise<Buffer>;
}

async function fetchBuffer(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to download document: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const displayDate = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.');

/**
 * Documents sent to the bot in a private chat: wFirma HR exports go to the HR import,
 * anything else the HR import does not recognize goes to the financial statement upload.
 */
export class DocumentHandler {
  private readonly download: (url: string) => Promise<Buffer>;

  constructor(private readonly deps: DocumentHandlerDeps) {
    this.download = deps.download ?? fetchBuffer;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async handleDocument(ctx: any, link: LinkedAccount): Promise<void> {
    if (ctx.chat?.type !== 'private') return;
    const locale = resolveLocale(ctx.from?.language_code);
    const t = getHRTranslations(locale);
    const doc = ctx.message?.document as { file_id: string; file_name?: string; file_size?: number } | undefined;
    if (!doc) return;

    const fileName = (doc.file_name ?? 'file').slice(0, 200);
    const lower = fileName.toLowerCase();
    if (!ACCEPTED.some((ext) => lower.endsWith(ext))) {
      await ctx.reply(t.import.notHrFile);
      return;
    }
    if ((doc.file_size ?? 0) > MAX_BYTES) {
      await ctx.reply(t.import.tooLarge);
      return;
    }

    await ctx.sendChatAction?.('typing');
    const fileLink = await ctx.telegram.getFileLink(doc.file_id);
    const buffer = await this.download(fileLink.toString());

    if (!lower.endsWith('.xml')) {
      try {
        const result = await this.deps.importHrFile(link.userId, buffer, fileName);
        let text = formatImportResult(result, locale);
        if (result.pending.length) text += `\n\n${t.import.confirmHere}`;
        await this.replyMarkdown(ctx, text);
        return;
      } catch (error) {
        if (error instanceof HrAdminOnlyError) {
          await ctx.reply(t.adminOnly);
          return;
        }
        const notHr = error instanceof HrFileError && error.code === 'not_hr_file';
        if (!notHr || lower.endsWith('.csv')) {
          if (!(error instanceof HrFileError)) logger.error('[TelegramBot] HR import failed', { error: (error as Error).message });
          await ctx.reply(t.import.notHrFile);
          return;
        }
      }
    }

    try {
      const statement = await this.deps.uploadStatement(link.userId, buffer, fileName);
      await ctx.reply(
        t.import.statementSaved.replace('{from}', displayDate(statement.periodFrom)).replace('{to}', displayDate(statement.periodTo)),
      );
    } catch (error) {
      const fs = getFinancialStatementTranslations(locale);
      if (error instanceof StatementParseError) {
        const byCode = { invalid_xml: fs.invalidXml, missing_period: fs.missingPeriod, period_in_future: fs.periodInFuture };
        await ctx.reply(error.code === 'unsupported_format' ? t.import.notHrFile : byCode[error.code]);
        return;
      }
      if (error instanceof StatementAccessError) {
        await ctx.reply(fs.notAllowed);
        return;
      }
      logger.error('[TelegramBot] Statement upload failed', { error: (error as Error).message });
      await ctx.reply(t.import.notHrFile);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async replyMarkdown(ctx: any, markdown: string) {
    for (const chunk of splitMessage(convertToTelegramMarkdown(markdown))) {
      try {
        await ctx.reply(chunk, { parse_mode: 'MarkdownV2' });
      } catch {
        // eslint-disable-next-line no-useless-escape
        await ctx.reply(chunk.replace(/\\([_*\[\]()~`>#\+\-=|{}.!\\])/g, '$1'));
      }
    }
  }
}
