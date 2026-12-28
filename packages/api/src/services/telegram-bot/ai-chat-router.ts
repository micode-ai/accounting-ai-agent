import { Context } from 'telegraf';
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { AIChatService } from '../ai-chat/ai-chat.service';
import type { ChatMessage } from '../../types/ai-chat.types';
import { REMINDER_TOOL_NAMES } from '../ai-chat/tools/reminder.tools';
import { convertToTelegramMarkdown, splitMessage } from './markdown-converter';
import type { ReminderActionsHandler } from './reminder-actions';
import type { HRService } from '../hr';
import { getHRTranslations, type Locale } from '../../i18n';

type LinkedAccount = { id: string; userId: string; activeConversationId: string | null };

export class AIChatRouter {
  constructor(
    private readonly aiChatService: AIChatService,
    private readonly reminderActions?: Pick<ReminderActionsHandler, 'sendKeyboard'>,
    private readonly payslips?: Pick<HRService, 'downloadPayslip' | 'downloadMonthPayslips'>,
  ) {}

  /**
   * Route a plain-text message to the AI chat service. Creates a conversation
   * if the user has none active, then sends the message and replies with the
   * AI response formatted for Telegram.
   *
   * Caller must have already verified the rate limit and resolved `link`.
   */
  async route(
    ctx: Context & { message: { text: string } },
    link: LinkedAccount,
  ): Promise<void> {
    const messageText = ctx.message.text;

    let conversationId = link.activeConversationId;
    if (!conversationId) {
      const conversation = await this.aiChatService.createConversation(link.userId);
      conversationId = conversation.id;
      await prisma.telegramLink.update({
        where: { id: link.id },
        data: { activeConversationId: conversationId },
      });
    }

    await ctx.sendChatAction('typing');

    // Outside a private chat with the bot the answer is posted to everyone in the chat: AI Budget runs with
    // the company-only scope there, as in a conversation shared with the organization. Unknown → company-only.
    const aiBudgetCompanyOnly = ctx.chat?.type !== 'private';
    const result = await this.aiChatService.sendMessage(conversationId, link.userId, messageText, undefined, { aiBudgetCompanyOnly });

    const responseText =
      typeof result.assistantMessage.content === 'string' ? result.assistantMessage.content : '';
    const telegramText = convertToTelegramMarkdown(responseText);
    const chunks = splitMessage(telegramText);

    for (const chunk of chunks) {
      try {
        await ctx.reply(chunk, { parse_mode: 'MarkdownV2' });
      } catch (parseError) {
        logger.warn('[AIChatRouter] MarkdownV2 parse failed, sending as plain text', {
          error: (parseError as Error).message,
        });
        // eslint-disable-next-line no-useless-escape
        const plainText = chunk.replace(/\\([_*\[\]()~`>#\+\-=|{}.!\\])/g, '$1');
        await ctx.reply(plainText);
      }
    }

    // Private chats only: a group would expose the user's reminder titles to everyone in it.
    if (this.reminderActions && ctx.chat?.type === 'private' && result.toolsUsed?.some(name => (REMINDER_TOOL_NAMES as readonly string[]).includes(name))) {
      await this.reminderActions.sendKeyboard(ctx, link.userId);
    }

    // Private chats only: a payslip file in a group would show the salary to everyone in it.
    const attachments = result.assistantMessage.metadata?.payslips ?? [];
    if (this.payslips && ctx.chat?.type === 'private' && attachments.length > 0) {
      await this.sendPayslips(ctx, link.userId, attachments, result.locale ?? 'pl');
    }
  }

  /** Renders each payslip for the linked user (access is checked again) and sends it; one failure line if any file failed. */
  private async sendPayslips(
    ctx: Context,
    userId: string,
    attachments: NonNullable<NonNullable<ChatMessage['metadata']>['payslips']>,
    locale: Locale,
  ): Promise<void> {
    let failed = false;
    for (const a of attachments) {
      try {
        const file = a.kind === 'record'
          ? await this.payslips!.downloadPayslip(userId, a.recordId)
          : await this.payslips!.downloadMonthPayslips(userId, a.period);
        await ctx.replyWithDocument({ source: file.buffer, filename: file.fileName });
      } catch (error) {
        failed = true;
        logger.error('[AIChatRouter] Payslip file failed', { error: (error as Error).name });
      }
    }
    if (failed) await ctx.reply(getHRTranslations(locale).payslipChat.sendFailed);
  }
}
