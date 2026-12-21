/**
 * AI Budget tools beyond expenses: receipt lines and prices, projects and tags, incomes, debts, shopping lists and
 * savings goals. Bound together with the expense tools (same `ai_budget_` prefix, so LangSmith redaction and memory
 * skipping apply) and under the same rules: the shared-chat scope sees only the company account, every account read
 * outside the company flags the conversation, every write needs an explicit accountId and the user's confirmation,
 * and nothing from a payload is logged. Nothing here is stored in the DB: reads are live, cached as ciphertext in
 * Redis for at most 300 s (`AiBudgetExtrasService`).
 *
 * Schemas are built inside `createAiBudgetMoreTools`, not at module level: this module and `ai-budget.tools.ts`
 * import each other.
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { warsawMonthWindow } from '../../ai-budget/ai-budget.domain';
import type { AccountRow } from '../../ai-budget/ai-budget.repository';
import type { AiBudgetLabel } from '../../ai-budget/ai-budget.types';
import type { AiBudgetScope } from '../../ai-budget/ai-budget.config';
import { AiBudgetApiError, AiBudgetNotConnectedError, AiBudgetReconnectRequiredError } from '../../ai-budget/ai-budget-errors';
import { AiBudgetScopeMissing, type AiBudgetExtrasService } from '../../ai-budget/ai-budget-extras.service';
import { AiBudgetWriteRefused } from '../../ai-budget/ai-budget-expenses.service';
import { accountName, fill, labelTag, untrustedText } from '../formatters/ai-budget.formatter';
import {
  accountHeading, formatDebts, formatGoals, formatIncomes, formatPriceHistory, formatProducts, formatProjectExpenses,
  formatProjectsAndTags, formatReceiptItems, formatShopping, formatShoppingAdded, formatShoppingItemUpdated, incomeSummary,
} from '../formatters/ai-budget-more.formatter';
import { ACCOUNT_ID, AMOUNT, CURRENCY, DATE, LABEL, readable, strip, type AiBudgetToolContext, type Toolkit } from './ai-budget.tools';

/** Pages of 200 read for one project's expenses before the list is reported as truncated. */
const PROJECT_MAX_PAGES = 10;

/** A route AI Budget does not serve yet answers a 404 without the public API's `not_found` envelope. */
const isMissingRoute = (err: unknown): boolean => err instanceof AiBudgetApiError && err.status === 404 && err.code !== 'not_found';

type ReadSetArgs = { label?: AiBudgetLabel | null; accountId?: string | null };

export function createAiBudgetMoreTools(ctx: AiBudgetToolContext, k: Toolkit, extras: AiBudgetExtrasService): StructuredToolInterface[] {
  const m = k.t.more;
  const now = ctx.now ?? (() => new Date());
  const mk = tool as unknown as (fn: (args: never) => Promise<string>, cfg: { name: string; description: string; schema: z.ZodTypeAny }) => StructuredToolInterface;

  /** Errors of the new features first, then the shared mapping (reconnect, read-only, refusals...). */
  const message = (err: unknown, extra: { categoryName?: string; write?: boolean } = {}): string => {
    if (extra.write && err instanceof AiBudgetApiError && err.status === 0) return m.outcomeUnknown;
    if (err instanceof AiBudgetScopeMissing) return m.scopeMissing;
    if (isMissingRoute(err)) return m.featureUnavailable;
    if (err instanceof AiBudgetApiError) {
      if (err.status === 403 && err.code === 'insufficient_scope') return m.scopeMissing;
      if (err.status === 403 && err.code === 'account_encrypted') return m.encryptedWriteAny;
      if (err.status === 404) return m.notFound;
    }
    return k.errorMessage(err, extra);
  };

  /** Reconnect gate, scope gate, then the body; every failure becomes localized text. */
  const guard = <A>(name: string, scopes: AiBudgetScope[], body: (args: A) => Promise<string>, extra?: (args: A) => { categoryName?: string; write?: boolean }) =>
    async (args: A): Promise<string> => {
      if (ctx.connectionStatus === 'needs_reconnect') return k.t.reconnect;
      try {
        await extras.requireScopes(ctx.userId, scopes);
        return await body(args);
      } catch (err) {
        const code = err instanceof AiBudgetApiError ? err.code : err instanceof AiBudgetWriteRefused ? err.reason : (err as Error)?.name ?? 'unknown';
        logger.warn('AI Budget chat tool failed', { userId: ctx.userId, tool: name, code });
        return message(err, extra ? extra(args) : {});
      }
    };

  /**
   * Runs a read on every readable account of the set. One account failing (encrypted, not granted, an outage) is
   * reported in its own section as unknown, never as empty; a missing scope or an AI Budget without the route
   * stops the whole answer, since every account would fail the same way.
   */
  const perAccount = async <T>(
    set: AccountRow[], read: (a: AccountRow) => Promise<T>, onEncrypted?: (a: AccountRow) => string,
  ): Promise<{ ok: Array<{ account: AccountRow; value: T }>; notes: string[] }> => {
    const ok: Array<{ account: AccountRow; value: T }> = [];
    const notes: string[] = [];
    for (const a of set) {
      if (!readable(a)) {
        notes.push(`${accountHeading(a, ctx.locale)}\n${k.t.inactive}`);
        continue;
      }
      k.touch([a]);
      try {
        ok.push({ account: a, value: await read(a) });
      } catch (err) {
        if (err instanceof AiBudgetScopeMissing || isMissingRoute(err)) throw err;
        if (err instanceof AiBudgetApiError && err.status === 403 && err.code === 'insufficient_scope') throw err;
        if (err instanceof AiBudgetApiError && err.code === 'account_encrypted' && onEncrypted) {
          notes.push(onEncrypted(a));
          continue;
        }
        // The whole connection is gone: the shared mapping answers with the reconnect message.
        if (err instanceof AiBudgetReconnectRequiredError || err instanceof AiBudgetNotConnectedError) throw err;
        logger.warn('AI Budget chat account read failed', { userId: ctx.userId, code: err instanceof AiBudgetApiError ? err.code : 'unknown' });
        notes.push(`${accountHeading(a, ctx.locale)}\n${fill(m.accountFailed, { name: accountName(a.name, ctx.locale) })}`);
      }
    }
    return { ok, notes };
  };

  /** For a write: the account by explicit id, in scope, readable, read-write. */
  const writable = async (accountId: string): Promise<AccountRow | string> => {
    const r = await k.resolve(accountId, { needReadable: true });
    if (!r.ok) return r.message;
    if (r.row.access !== 'read_write') return k.t.readOnly;
    k.touch([r.row]);
    return r.row;
  };

  const readSetSchema = {
    label: LABEL.nullable().optional().describe('Only accounts with this label'),
    accountId: ACCOUNT_ID.nullable().optional(),
  };
  const encryptedItems = (a: AccountRow) => `${accountHeading(a, ctx.locale)}\n${fill(m.encryptedItems, { name: accountName(a.name, ctx.locale) })}`;
  const joinParts = (parts: string[]): string => parts.filter(Boolean).join('\n\n');

  // ---- receipt lines and prices ----

  const searchReceiptItems = mk(
    guard('ai_budget_search_receipt_items', ['expenses:read'], async (args: ReadSetArgs & {
      search: string; dateFrom?: string | null; dateTo?: string | null; limit?: number | null;
    }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const { ok, notes } = await perAccount(set, (a) => extras.searchReceiptItems(ctx.userId, a, {
        search: args.search, limit: args.limit ?? 30, ...(args.dateFrom ? { dateFrom: args.dateFrom } : {}), ...(args.dateTo ? { dateTo: args.dateTo } : {}),
      }), encryptedItems);
      return joinParts([
        ...ok.map(({ account, value }) => `${accountHeading(account, ctx.locale)}\n${formatReceiptItems(value, args.search, ctx.locale)}`),
        ...notes,
      ]);
    }),
    {
      name: 'ai_budget_search_receipt_items',
      description: 'Search the line items of scanned receipts in AI Budget (e.g. "paliwo", "papier A4", "kawa") by text in the line or its product name, with totals of what was paid over ALL matching lines per currency. Use it for "how much did I spend on X" at the product level. Receipt lines are printed in the language of the receipt (mostly Polish), not the user\'s: search the receipt\'s words with alternatives separated by "|" (e.g. "benzyna|paliwo|pb95|diesel" for fuel), never a translated word alone. No match does NOT mean no spending: the purchase may have no scanned receipt. Not available for end-to-end encrypted accounts.',
      schema: z.object({
        ...readSetSchema,
        search: z.string().trim().min(2).max(100).describe('Text to find in the receipt line or product name (at least 2 characters), in the receipt\'s language; separate alternatives with "|" (up to 8), e.g. "benzyna|paliwo|fuel"'),
        dateFrom: DATE.nullable().optional().describe('Start date YYYY-MM-DD inclusive; omit for all time'),
        dateTo: DATE.nullable().optional().describe('End date YYYY-MM-DD inclusive'),
        limit: z.number().int().min(1).max(100).nullable().optional().describe('How many lines to list (default 30); totals cover all matches'),
      }),
    },
  );

  const listProducts = mk(
    guard('ai_budget_list_products', ['expenses:read'], async (args: ReadSetArgs & { search?: string | null }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const { ok, notes } = await perAccount(set, (a) => extras.listProducts(ctx.userId, a, args.search ?? undefined), encryptedItems);
      return joinParts([...ok.map(({ account, value }) => `${accountHeading(account, ctx.locale)}\n${formatProducts(value, ctx.locale)}`), ...notes]);
    }),
    {
      name: 'ai_budget_list_products',
      description: 'List products bought on scanned receipts in AI Budget (normalized names), most often bought first, with purchase count and last purchase date. Pass a product name exactly as listed to ai_budget_product_price_history.',
      schema: z.object({ ...readSetSchema, search: z.string().trim().min(1).max(100).nullable().optional().describe('Only products whose name contains this text') }),
    },
  );

  const priceHistory = mk(
    guard('ai_budget_product_price_history', ['expenses:read'], async (args: { accountId: string; product: string }) => {
      const r = await k.resolve(args.accountId, { needReadable: true });
      if (!r.ok) return r.message;
      k.touch([r.row]);
      try {
        const h = await extras.getProductPriceHistory(ctx.userId, r.row, args.product);
        return `${accountHeading(r.row, ctx.locale)}\n${formatPriceHistory(h, ctx.locale)}`;
      } catch (err) {
        if (err instanceof AiBudgetApiError && err.status === 404 && err.code === 'not_found') {
          return fill(m.productNotFound, { product: untrustedText(args.product, 100) ?? '' });
        }
        if (err instanceof AiBudgetApiError && err.code === 'account_encrypted') return encryptedItems(r.row);
        throw err;
      }
    }),
    {
      name: 'ai_budget_product_price_history',
      description: 'Price history of one product in one AI Budget account: the latest unit price per store (cheapest first) and recent purchases. Use it for "where is X cheapest" or "how did the price of X change". Requires accountId and the product name exactly as ai_budget_list_products returned it.',
      schema: z.object({ accountId: ACCOUNT_ID, product: z.string().trim().min(1).max(200).describe('Product name exactly as listed by ai_budget_list_products') }),
    },
  );

  // ---- projects and tags ----

  const projectsAndTags = mk(
    guard('ai_budget_list_projects_and_tags', ['expenses:read'], async (args: ReadSetArgs & { includeArchived?: boolean | null }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const { ok, notes } = await perAccount(set, async (a) => ({
        projects: await extras.listProjects(ctx.userId, a, !!args.includeArchived),
        tags: await extras.listTags(ctx.userId, a),
      }));
      return joinParts([
        ...ok.map(({ account, value }) => `${accountHeading(account, ctx.locale)}\n${formatProjectsAndTags(value.projects, value.tags, ctx.locale)}`),
        ...notes,
      ]);
    }),
    {
      name: 'ai_budget_list_projects_and_tags',
      description: 'List AI Budget projects (e.g. a renovation, a trip, a client job) with dates and budget, and tags with how often they are used. Use ai_budget_project_expenses for the spending of one project.',
      schema: z.object({ ...readSetSchema, includeArchived: z.boolean().nullable().optional().describe('Also list archived projects') }),
    },
  );

  const projectExpenses = mk(
    guard('ai_budget_project_expenses', ['expenses:read'], async (args: {
      accountId: string; projectName: string; dateFrom?: string | null; dateTo?: string | null; limit?: number | null;
    }) => {
      const r = await k.resolve(args.accountId, { needReadable: true });
      if (!r.ok) return r.message;
      k.touch([r.row]);
      const projects = await extras.listProjects(ctx.userId, r.row, true);
      const wanted = args.projectName.trim().toLowerCase();
      const named = projects.data.filter((p) => p.name !== null);
      const project = named.find((p) => (p.name as string).trim().toLowerCase() === wanted)
        ?? (named.filter((p) => (p.name as string).toLowerCase().includes(wanted)).length === 1
          ? named.find((p) => (p.name as string).toLowerCase().includes(wanted))
          : undefined);
      if (!project) {
        return fill(m.projectNotFound, {
          name: untrustedText(args.projectName, 60) ?? '',
          list: named.map((p) => untrustedText(p.name, 60)).filter(Boolean).join(', ') || '—',
        });
      }
      const { expenses, truncated } = await extras.listProjectExpenses(ctx.userId, r.row, {
        projectId: project.id, ...(args.dateFrom ? { dateFrom: args.dateFrom } : {}), ...(args.dateTo ? { dateTo: args.dateTo } : {}),
      }, PROJECT_MAX_PAGES);
      return `${accountHeading(r.row, ctx.locale)}\n${formatProjectExpenses(project, expenses, truncated, args.limit ?? 20, ctx.locale)}`;
    }),
    {
      name: 'ai_budget_project_expenses',
      description: 'Spending of one AI Budget project (all its expenses, per currency, and what is left of its budget). Debts and bill shares owed back are not counted. Requires accountId and the project name.',
      schema: z.object({
        accountId: ACCOUNT_ID,
        projectName: z.string().trim().min(1).max(100).describe('Project name as the user says it (case-insensitive)'),
        dateFrom: DATE.nullable().optional().describe('Start date YYYY-MM-DD inclusive; omit for the whole project'),
        dateTo: DATE.nullable().optional(),
        limit: z.number().int().min(1).max(50).nullable().optional().describe('How many expenses to list (default 20); totals cover all'),
      }),
    },
  );

  // ---- incomes ----

  const getIncomes = mk(
    guard('ai_budget_get_incomes', ['incomes:read'], async (args: ReadSetArgs & { dateFrom?: string | null; dateTo?: string | null; limit?: number | null }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const month = warsawMonthWindow(now(), 0);
      const range = { from: args.dateFrom ?? month.from, to: args.dateTo ?? month.to };
      const { ok, notes } = await perAccount(set, async (a) => {
        const res = await extras.listIncomes(ctx.userId, a, { dateFrom: range.from, dateTo: range.to });
        let categories = new Map<string, string | null>();
        try {
          categories = await extras.incomeCategoryNames(ctx.userId, a);
        } catch {
          logger.warn('AI Budget chat income categories unavailable', { userId: ctx.userId });
        }
        return { ...res, categories };
      });
      const sections = ok.map(({ account, value }) => ({ account, incomes: value.incomes, truncated: value.truncated, categories: value.categories }));
      return joinParts([formatIncomes(sections, range, args.limit ?? 20, ctx.locale), ...notes]);
    }),
    {
      name: 'ai_budget_get_incomes',
      description: 'List AI Budget incomes (salary, client payments, refunds...) with totals per account and per currency. Period defaults to the current month. These are AI Budget records, not wFirma sales invoices.',
      schema: z.object({
        ...readSetSchema,
        dateFrom: DATE.nullable().optional().describe('Start date YYYY-MM-DD inclusive; pass it whenever the user names a period'),
        dateTo: DATE.nullable().optional().describe('End date YYYY-MM-DD inclusive'),
        limit: z.number().int().min(1).max(50).nullable().optional().describe('How many incomes to list per account (default 20); totals cover all'),
      }),
    },
  );

  const createIncome = mk(
    guard('ai_budget_create_income', ['incomes:write'], async (args: {
      accountId: string; amount: string; date: string; currency?: string | null; categoryName?: string | null; description?: string | null;
    }) => {
      const row = await writable(args.accountId);
      if (typeof row === 'string') return row;
      const input = strip({ amount: args.amount, date: args.date, currency: args.currency?.toUpperCase(), categoryName: args.categoryName, description: args.description }) as {
        amount: string; date: string; currency?: string; categoryName?: string; description?: string;
      };
      const { income } = await extras.createIncome(ctx.userId, row.id, input, k.writeOptions());
      return fill(m.incomeCreated, { summary: incomeSummary(income, row, ctx.locale) });
    }, (a) => ({ categoryName: a.categoryName ?? undefined, write: true })),
    {
      name: 'ai_budget_create_income',
      description: 'Record an income in one AI Budget account. Requires an explicit accountId. Before calling, state the amount, date and target account with its label to the user and get confirmation.',
      schema: z.object({
        accountId: ACCOUNT_ID,
        amount: AMOUNT.describe('Amount as a decimal string, at most 2 decimals, e.g. "4200.00"'),
        date: DATE.describe('Income date YYYY-MM-DD'),
        currency: CURRENCY.nullable().optional().describe('Defaults to the account currency'),
        categoryName: z.string().max(100).nullable().optional().describe('Income category name as it exists in that account'),
        description: z.string().max(500).nullable().optional(),
      }),
    },
  );

  const updateIncome = mk(
    guard('ai_budget_update_income', ['incomes:write'], async (args: {
      accountId: string; incomeId: string; amount?: string | null; date?: string | null; currency?: string | null;
      categoryName?: string | null; description?: string | null;
    }) => {
      const row = await writable(args.accountId);
      if (typeof row === 'string') return row;
      // amount/date/currency: null means "not given"; categoryName/description: null clears the field.
      const patch: { amount?: string; date?: string; currency?: string; categoryName?: string | null; description?: string | null } = {};
      if (args.amount != null) patch.amount = args.amount;
      if (args.date != null) patch.date = args.date;
      if (args.currency != null) patch.currency = args.currency.toUpperCase();
      if (args.categoryName !== undefined) patch.categoryName = args.categoryName;
      if (args.description !== undefined) patch.description = args.description;
      if (Object.keys(patch).length === 0) return k.t.nothingToUpdate;
      const { income } = await extras.updateIncome(ctx.userId, row.id, args.incomeId, patch, k.writeOptions());
      return fill(m.incomeUpdated, { summary: incomeSummary(income, row, ctx.locale) });
    }, (a) => ({ categoryName: a.categoryName ?? undefined, write: true })),
    {
      name: 'ai_budget_update_income',
      description: 'Change an income in one AI Budget account. Requires accountId and incomeId (from ai_budget_get_incomes). Pass only the fields to change; null for categoryName or description clears it. Confirm the change, the account and its label with the user first.',
      schema: z.object({
        accountId: ACCOUNT_ID,
        incomeId: z.string().uuid().describe('Income id from ai_budget_get_incomes'),
        amount: AMOUNT.nullable().optional(),
        date: DATE.nullable().optional(),
        currency: CURRENCY.nullable().optional(),
        categoryName: z.string().max(100).nullable().optional(),
        description: z.string().max(500).nullable().optional(),
      }),
    },
  );

  const deleteIncome = mk(
    guard('ai_budget_delete_income', ['incomes:write'], async (args: { accountId: string; incomeId: string }) => {
      const row = await writable(args.accountId);
      if (typeof row === 'string') return row;
      await extras.deleteIncome(ctx.userId, row.id, args.incomeId, k.writeOptions());
      return fill(m.incomeDeleted, { summary: `${labelTag(row.label, ctx.locale)} ${accountName(row.name, ctx.locale)}` });
    }, () => ({ write: true })),
    {
      name: 'ai_budget_delete_income',
      description: 'Delete an income from one AI Budget account. Requires accountId and incomeId. Warn that it cannot be undone from here and confirm the account and its label first.',
      schema: z.object({ accountId: ACCOUNT_ID, incomeId: z.string().uuid().describe('Income id from ai_budget_get_incomes') }),
    },
  );

  // ---- debts ----

  const getDebts = mk(
    guard('ai_budget_get_debts', ['debts:read'], async (args: ReadSetArgs & { includePaid?: boolean | null }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const { ok, notes } = await perAccount(set, (a) => extras.getDebts(ctx.userId, a, !!args.includePaid));
      // In a shared chat (org members, Telegram groups) the names of real people stay out of the conversation.
      const hideNames = ctx.scope === 'company_only';
      return joinParts([formatDebts(ok.map(({ account, value }) => ({ account, debts: value })), ctx.locale, { hideNames }), ...notes]);
    }),
    {
      name: 'ai_budget_get_debts',
      description: 'Money lent and borrowed recorded in AI Budget: who owes the user and whom the user owes, remaining amounts per currency, due dates and status (open, overdue, repaid). Repaid debts only with includePaid. Contact names are personal data: mention them only when the user asks.',
      schema: z.object({ ...readSetSchema, includePaid: z.boolean().nullable().optional().describe('Also list fully repaid debts') }),
    },
  );

  // ---- shopping lists ----

  const getShopping = mk(
    guard('ai_budget_get_shopping_lists', ['shopping:read'], async (args: ReadSetArgs & { listId?: string | null; includeArchived?: boolean | null }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const { ok, notes } = await perAccount(set, async (a) => {
        const lists = await extras.listShoppingLists(ctx.userId, a, !!args.includeArchived);
        const want = args.listId ? lists.find((l) => l.id === args.listId) : lists.find((l) => l.is_default) ?? lists[0];
        const shown = want ? await extras.getShoppingList(ctx.userId, a, want.id) : null;
        return { lists, shown };
      });
      return joinParts([formatShopping(ok.map(({ account, value }) => ({ account, ...value })), ctx.locale), ...notes]);
    }),
    {
      name: 'ai_budget_get_shopping_lists',
      description: 'AI Budget shopping lists with how many items are left to buy, and the items of one list (the main list unless listId is given). Item ids in the result are for ai_budget_update_shopping_item and ai_budget_remove_shopping_item.',
      schema: z.object({
        ...readSetSchema,
        listId: z.string().uuid().nullable().optional().describe('A list id from a previous result; omit for the main list'),
        includeArchived: z.boolean().nullable().optional(),
      }),
    },
  );

  const addShopping = mk(
    guard('ai_budget_add_shopping_items', ['shopping:write'], async (args: {
      accountId: string; listId?: string | null; items: Array<{ label: string; quantity?: number | null; unitPrice?: number | null; note?: string | null }>;
    }) => {
      const row = await writable(args.accountId);
      if (typeof row === 'string') return row;
      const items = args.items.map((i) => strip({ label: i.label, quantity: i.quantity, unit_price: i.unitPrice, note: i.note }) as {
        label: string; quantity?: number; unit_price?: number; note?: string;
      });
      const { list } = await extras.addShoppingItems(ctx.userId, row.id, args.listId ?? undefined, items, k.writeOptions());
      return formatShoppingAdded(row, list, args.items.map((i) => i.label), ctx.locale);
    }, () => ({ write: true })),
    {
      name: 'ai_budget_add_shopping_items',
      description: 'Add items to an AI Budget shopping list (the main list unless listId is given; created if the account has none). Requires an explicit accountId. Confirm the items and the target account with the user first.',
      schema: z.object({
        accountId: ACCOUNT_ID,
        listId: z.string().uuid().nullable().optional(),
        items: z.array(z.object({
          label: z.string().trim().min(1).max(120).describe('What to buy, as the user said it'),
          quantity: z.number().positive().max(9999).nullable().optional(),
          unitPrice: z.number().min(0).max(9_999_999).nullable().optional().describe('Expected price per unit in the account currency'),
          note: z.string().max(500).nullable().optional(),
        })).min(1).max(50),
      }),
    },
  );

  const updateShopping = mk(
    guard('ai_budget_update_shopping_item', ['shopping:write'], async (args: {
      accountId: string; itemId: string; checked?: boolean | null; label?: string | null; quantity?: number | null;
      unitPrice?: number | null; note?: string | null;
    }) => {
      const row = await writable(args.accountId);
      if (typeof row === 'string') return row;
      // checked/label/quantity: null means "not given"; unitPrice/note: null clears the field.
      const patch: { checked?: boolean; label?: string; quantity?: number; unit_price?: number | null; note?: string | null } = {};
      if (args.checked != null) patch.checked = args.checked;
      if (args.label != null) patch.label = args.label;
      if (args.quantity != null) patch.quantity = args.quantity;
      if (args.unitPrice !== undefined) patch.unit_price = args.unitPrice;
      if (args.note !== undefined) patch.note = args.note;
      if (Object.keys(patch).length === 0) return k.t.nothingToUpdate;
      const { item } = await extras.updateShoppingItem(ctx.userId, row.id, args.itemId, patch, k.writeOptions());
      return formatShoppingItemUpdated(row, item, patch.checked !== undefined, ctx.locale);
    }, () => ({ write: true })),
    {
      name: 'ai_budget_update_shopping_item',
      description: 'Tick an AI Budget shopping-list item off (checked: true) or back, or change its label, quantity, expected price or note. Requires accountId and the item id from ai_budget_get_shopping_lists.',
      schema: z.object({
        accountId: ACCOUNT_ID,
        itemId: z.string().uuid().describe('Item id from ai_budget_get_shopping_lists'),
        checked: z.boolean().nullable().optional().describe('true = bought'),
        label: z.string().trim().min(1).max(120).nullable().optional(),
        quantity: z.number().positive().max(9999).nullable().optional(),
        unitPrice: z.number().min(0).max(9_999_999).nullable().optional().describe('null clears it'),
        note: z.string().max(500).nullable().optional().describe('null clears it'),
      }),
    },
  );

  const removeShopping = mk(
    guard('ai_budget_remove_shopping_item', ['shopping:write'], async (args: { accountId: string; itemId: string }) => {
      const row = await writable(args.accountId);
      if (typeof row === 'string') return row;
      await extras.removeShoppingItem(ctx.userId, row.id, args.itemId, k.writeOptions());
      return `${labelTag(row.label, ctx.locale)} ${accountName(row.name, ctx.locale)}: ${m.shoppingItemRemoved}`;
    }, () => ({ write: true })),
    {
      name: 'ai_budget_remove_shopping_item',
      description: 'Remove one item from an AI Budget shopping list. Requires accountId and the item id from ai_budget_get_shopping_lists. Confirm with the user first.',
      schema: z.object({ accountId: ACCOUNT_ID, itemId: z.string().uuid().describe('Item id from ai_budget_get_shopping_lists') }),
    },
  );

  // ---- savings goals ----

  const getGoals = mk(
    guard('ai_budget_get_savings_goals', ['goals:read'], async (args: ReadSetArgs & { includeClosed?: boolean | null }) => {
      const set = await k.readSet(args);
      if (typeof set === 'string') return set;
      const { ok, notes } = await perAccount(set, (a) => extras.listSavingsGoals(ctx.userId, a, !!args.includeClosed));
      return joinParts([formatGoals(ok.map(({ account, value }) => ({ account, goals: value })), ctx.locale), ...notes]);
    }),
    {
      name: 'ai_budget_get_savings_goals',
      description: 'AI Budget savings goals with target, amount saved, what is left, progress and deadline. Reached or cancelled goals only with includeClosed.',
      schema: z.object({ ...readSetSchema, includeClosed: z.boolean().nullable().optional() }),
    },
  );

  return [
    searchReceiptItems, listProducts, priceHistory, projectsAndTags, projectExpenses,
    getIncomes, createIncome, updateIncome, deleteIncome, getDebts,
    getShopping, addShopping, updateShopping, removeShopping, getGoals,
  ];
}
