import crypto from 'crypto';
import { prisma } from '../../lib/prisma';
import type { RedisLike } from '../../lib/redis';
import { logger } from '../../utils/logger';
import { getRemindersTranslations, Locale } from '../../i18n';
import type { RemindersService } from '../reminders/reminders.service';
import { ReminderNotFoundError, ReminderValidationError } from '../reminders/reminders.types';

const MAX_ITEMS = 8;
const MAX_TITLE_LENGTH = 40;
const TOKEN_TTL_SECONDS = 7 * 24 * 3600;
const TOKEN_KEY_PREFIX = 'telegram:rem:';
const DONE_ICON = '✅';
const UNDO_ICON = '↩️';

interface ReminderActionsDeps {
  remindersService: Pick<RemindersService, 'list' | 'setStatus'>;
  redis: Pick<RedisLike, 'get' | 'setEx'>;
}

interface StoredToken {
  userId: string;
  key: string;
  title: string;
  date: string;
}

interface InlineButton {
  text: string;
  callback_data: string;
}

function resolveLocale(languageCode: string | undefined): Locale {
  const lang = languageCode ?? 'pl';
  if (lang.startsWith('ru')) return 'ru';
  if (lang.startsWith('en')) return 'en';
  return 'pl';
}

function truncate(title: string): string {
  const chars = Array.from(title);
  return chars.length > MAX_TITLE_LENGTH ? `${chars.slice(0, MAX_TITLE_LENGTH - 1).join('')}…` : title;
}

/** YYYY-MM-DD -> DD.MM */
function shortDate(date: string): string {
  const [, month, day] = date.split('-');
  return `${day}.${month}`;
}

function buttonText(icon: string, title: string, date: string): string {
  return `${icon} ${truncate(title)} · ${shortDate(date)}`;
}

/** Inline-keyboard buttons that let a Telegram user mark reminders done right under an AI answer. */
export class ReminderActionsHandler {
  private readonly remindersService: ReminderActionsDeps['remindersService'];

  private readonly redis: ReminderActionsDeps['redis'];

  constructor({ remindersService, redis }: ReminderActionsDeps) {
    this.remindersService = remindersService;
    this.redis = redis;
  }

  /** Sends one extra message with a "mark done" button per actionable reminder. Never throws. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async sendKeyboard(ctx: any, userId: string): Promise<void> {
    try {
      const locale = resolveLocale(ctx.from?.language_code);
      const t = getRemindersTranslations(locale);
      const { items } = await this.remindersService.list(userId, { locale, includeWfirma: false });
      const actionable = items
        .filter(i => (i.kind === 'tax' || i.kind === 'custom') && (i.status === 'open' || i.status === 'suggested'))
        .slice(0, MAX_ITEMS);
      if (actionable.length === 0) return;

      const rows: InlineButton[][] = [];
      for (const item of actionable) {
        const token = crypto.randomBytes(6).toString('base64url');
        const stored: StoredToken = { userId, key: item.key, title: item.title, date: item.date };
        await this.redis.setEx(`${TOKEN_KEY_PREFIX}${token}`, TOKEN_TTL_SECONDS, JSON.stringify(stored));
        rows.push([{ text: buttonText(DONE_ICON, item.title, item.date), callback_data: `rem:d:${token}` }]);
      }
      await ctx.reply(t.tgPrompt, { reply_markup: { inline_keyboard: rows } });
    } catch (error) {
      logger.warn('[ReminderActions] Failed to send reminder keyboard', {
        userId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  /** Handles `rem:d:<token>` (done) and `rem:o:<token>` (undo). Never throws. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async handleCallback(ctx: any, data: string): Promise<void> {
    const t = getRemindersTranslations(resolveLocale(ctx.from?.language_code));
    let userId: string | undefined;
    try {
      const [, action, token] = data.split(':');
      const status = action === 'd' ? 'done' : 'open';

      const raw = token ? await this.redis.get(`${TOKEN_KEY_PREFIX}${token}`) : null;
      if (!raw) {
        await ctx.answerCbQuery(t.tgExpired);
        return;
      }
      const stored = JSON.parse(raw) as StoredToken;
      userId = stored.userId;

      const link = await prisma.telegramLink.findUnique({ where: { telegramUserId: String(ctx.from?.id) } });
      if (!link || link.userId !== stored.userId) {
        await ctx.answerCbQuery(t.tgNotAllowed);
        return;
      }

      await this.remindersService.setStatus(stored.userId, stored.key, status);
      await ctx.answerCbQuery(status === 'done' ? t.tgDone : t.tgUndone);

      const current = ctx.callbackQuery?.message?.reply_markup?.inline_keyboard as InlineButton[][] | undefined;
      if (!current) return;
      const swapped: InlineButton = status === 'done'
        ? { text: buttonText(UNDO_ICON, stored.title, stored.date), callback_data: `rem:o:${token}` }
        : { text: buttonText(DONE_ICON, stored.title, stored.date), callback_data: `rem:d:${token}` };
      const inline_keyboard = current.map(row => row.map(b => (b.callback_data.endsWith(`:${token}`) ? swapped : b)));
      try {
        await ctx.editMessageReplyMarkup({ inline_keyboard });
      } catch { /* best effort — e.g. message not modified */ }
    } catch (error) {
      logger.error('[ReminderActions] Failed to handle reminder button', {
        userId,
        error: error instanceof Error ? error.message : 'unknown',
      });
      const gone = error instanceof ReminderNotFoundError || error instanceof ReminderValidationError;
      try {
        await ctx.answerCbQuery(gone ? t.tgGone : t.tgError);
      } catch { /* already answered or expired */ }
    }
  }
}
