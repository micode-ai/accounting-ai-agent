import { randomUUID } from 'crypto';
import { logger } from '../../utils/logger';
import type { AccountRow, AiBudgetRepository } from './ai-budget.repository';
import type {
  DebtSummaryWire, ProductListWire, PublicExpenseWire, ProductPriceHistoryWire, ProjectListWire, PublicIncomeWire, ReceiptItemSearchWire,
  SavingsGoalWire, ShoppingItemWire, ShoppingListSummaryWire, ShoppingListWire, TagListWire,
} from './ai-budget.types';
import { missingAiBudgetScopes, type AiBudgetScope } from './ai-budget.config';
import type {
  AiBudgetApiClient, IncomeCreateBody, IncomeUpdateBody, ShoppingItemInput, ShoppingItemPatch,
} from './ai-budget-api.client';
import { AiBudgetApiError } from './ai-budget-errors';
import { AiBudgetWriteRefused, isReadable } from './ai-budget-expenses.service';
import type { AiBudgetLiveReadService } from './ai-budget-live.service';

/** Pages of 200 read for one income list before it is reported as truncated (same bound as live expenses). */
export const INCOME_MAX_PAGES = 10;
const PAGE_LIMIT = 200;

/** The grant does not carry the scope a feature needs: the user must reconnect to give it. */
export class AiBudgetScopeMissing extends Error {
  constructor(readonly scopes: AiBudgetScope[]) {
    super('AI Budget connection lacks a scope');
    this.name = 'AiBudgetScopeMissing';
  }
}

export interface IncomeListResult { incomes: PublicIncomeWire[]; truncated: boolean }

export interface AiBudgetExtrasDeps {
  repo: Pick<AiBudgetRepository, 'listAccounts' | 'getConnection'>;
  live: Pick<AiBudgetLiveReadService, 'read' | 'listCategories' | 'invalidate'>;
  api: Pick<
    AiBudgetApiClient,
    | 'listExpenses' | 'searchReceiptItems' | 'listProducts' | 'getProductPriceHistory' | 'listTags' | 'listProjects' | 'listIncomes' | 'getDebts'
    | 'listShoppingLists' | 'getShoppingList' | 'listSavingsGoals' | 'createIncome' | 'updateIncome' | 'deleteIncome'
    | 'addShoppingItems' | 'updateShoppingItem' | 'removeShoppingItem'
  >;
}

/**
 * Receipt lines, prices, tags, projects, incomes, debts, shopping lists and savings goals. Never stored in the DB,
 * for any label: every read is live and cached only as ciphertext in Redis for at most 300 s (the live service),
 * every write bumps the account's cache version. Nothing from a payload is logged. Account choice and the
 * company-only scope of shared chats are the caller's (the chat toolkit); writes re-check them here.
 */
export class AiBudgetExtrasService {
  constructor(private readonly deps: AiBudgetExtrasDeps) {}

  /** Throws `AiBudgetScopeMissing` when the stored grant predates the scopes this feature needs. */
  async requireScopes(userId: string, scopes: AiBudgetScope[]): Promise<void> {
    const conn = await this.deps.repo.getConnection(userId);
    const missing = missingAiBudgetScopes(conn?.scope).filter((s) => scopes.includes(s));
    if (missing.length > 0) throw new AiBudgetScopeMissing(missing);
  }

  searchReceiptItems(userId: string, a: AccountRow, q: { search: string; dateFrom?: string; dateTo?: string; limit: number }): Promise<ReceiptItemSearchWire> {
    const query = { search: q.search, limit: q.limit, ...(q.dateFrom ? { date_from: q.dateFrom } : {}), ...(q.dateTo ? { date_to: q.dateTo } : {}) };
    return this.deps.live.read(userId, a, { kind: 'receipt_items', ...query }, () => this.deps.api.searchReceiptItems(userId, a.externalId, query));
  }

  listProducts(userId: string, a: AccountRow, search?: string): Promise<ProductListWire> {
    return this.deps.live.read(userId, a, { kind: 'products', search: search ?? null }, () => this.deps.api.listProducts(userId, a.externalId, search));
  }

  getProductPriceHistory(userId: string, a: AccountRow, product: string): Promise<ProductPriceHistoryWire> {
    return this.deps.live.read(userId, a, { kind: 'price_history', product }, () => this.deps.api.getProductPriceHistory(userId, a.externalId, product));
  }

  listTags(userId: string, a: AccountRow): Promise<TagListWire> {
    return this.deps.live.read(userId, a, { kind: 'tags' }, () => this.deps.api.listTags(userId, a.externalId));
  }

  listProjects(userId: string, a: AccountRow, includeArchived: boolean): Promise<ProjectListWire> {
    return this.deps.live.read(userId, a, { kind: 'projects', includeArchived }, () => this.deps.api.listProjects(userId, a.externalId, includeArchived));
  }

  async listIncomes(userId: string, a: AccountRow, q: { dateFrom: string; dateTo: string; categoryId?: string }): Promise<IncomeListResult> {
    return this.deps.live.read(userId, a, { kind: 'incomes', ...q }, async () => {
      const incomes: PublicIncomeWire[] = [];
      let cursor: string | undefined;
      let hasMore = false;
      for (let page = 0; page < INCOME_MAX_PAGES; page++) {
        const res = await this.deps.api.listIncomes(userId, a.externalId, {
          date_from: q.dateFrom, date_to: q.dateTo, ...(q.categoryId ? { category_id: q.categoryId } : {}),
          limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}),
        });
        incomes.push(...res.data);
        hasMore = res.has_more && !!res.next_cursor;
        if (!hasMore) break;
        cursor = res.next_cursor as string;
      }
      return { incomes, truncated: hasMore };
    });
  }

  /** Every expense of one project (all its pages up to `maxPages` × 200), newest first. */
  listProjectExpenses(
    userId: string, a: AccountRow, q: { projectId: string; dateFrom?: string; dateTo?: string }, maxPages: number,
  ): Promise<{ expenses: PublicExpenseWire[]; truncated: boolean }> {
    return this.deps.live.read(userId, a, { kind: 'project_expenses', ...q, maxPages }, async () => {
      const expenses: PublicExpenseWire[] = [];
      let cursor: string | undefined;
      let hasMore = false;
      for (let page = 0; page < maxPages; page++) {
        const res = await this.deps.api.listExpenses(userId, a.externalId, {
          project_id: q.projectId, ...(q.dateFrom ? { date_from: q.dateFrom } : {}), ...(q.dateTo ? { date_to: q.dateTo } : {}),
          limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}),
        });
        expenses.push(...res.data);
        hasMore = res.has_more && !!res.next_cursor;
        if (!hasMore) break;
        cursor = res.next_cursor as string;
      }
      return { expenses, truncated: hasMore };
    });
  }

  getDebts(userId: string, a: AccountRow, includePaid: boolean): Promise<DebtSummaryWire> {
    return this.deps.live.read(userId, a, { kind: 'debts', includePaid }, () => this.deps.api.getDebts(userId, a.externalId, includePaid));
  }

  listShoppingLists(userId: string, a: AccountRow, includeArchived: boolean): Promise<ShoppingListSummaryWire[]> {
    return this.deps.live.read(userId, a, { kind: 'shopping_lists', includeArchived }, () => this.deps.api.listShoppingLists(userId, a.externalId, includeArchived));
  }

  getShoppingList(userId: string, a: AccountRow, listId?: string): Promise<ShoppingListWire> {
    return this.deps.live.read(userId, a, { kind: 'shopping_list', listId: listId ?? null }, () => this.deps.api.getShoppingList(userId, a.externalId, listId));
  }

  listSavingsGoals(userId: string, a: AccountRow, includeClosed: boolean): Promise<SavingsGoalWire[]> {
    return this.deps.live.read(userId, a, { kind: 'goals', includeClosed }, () => this.deps.api.listSavingsGoals(userId, a.externalId, includeClosed));
  }

  /** Income category names of one account (id → name); hidden names are null. */
  async incomeCategoryNames(userId: string, a: AccountRow): Promise<Map<string, string | null>> {
    const cats = await this.deps.live.listCategories(userId, a);
    return new Map(cats.filter((c) => c.type === 'income').map((c) => [c.id, c.name]));
  }

  // ---- writes ----

  async createIncome(
    userId: string, accountRowId: string,
    input: { amount: string; date: string; currency?: string; categoryName?: string; description?: string },
    opts: { companyOnly: boolean },
  ): Promise<{ row: AccountRow; income: PublicIncomeWire }> {
    const row = await this.writableAccount(userId, accountRowId, opts);
    const body: IncomeCreateBody = { amount: input.amount, date: input.date };
    if (input.currency) body.currency = input.currency;
    if (input.categoryName !== undefined) body.category_id = await this.resolveIncomeCategory(userId, row, input.categoryName);
    if (input.description !== undefined) body.description = input.description;
    const key = randomUUID();
    let income: PublicIncomeWire;
    try {
      income = await this.deps.api.createIncome(userId, row.externalId, body, key);
    } catch (err) {
      // Unknown outcome (timeout, network): one retry with the same key cannot double-create.
      if (!(err instanceof AiBudgetApiError && err.status === 0)) throw err;
      income = await this.deps.api.createIncome(userId, row.externalId, body, key);
    } finally {
      // Also on failure: an unanswered create may have landed.
      await this.invalidate(userId, row);
    }
    return { row, income };
  }

  async updateIncome(
    userId: string, accountRowId: string, incomeId: string,
    patch: { amount?: string; date?: string; currency?: string; categoryName?: string | null; description?: string | null },
    opts: { companyOnly: boolean },
  ): Promise<{ row: AccountRow; income: PublicIncomeWire }> {
    const row = await this.writableAccount(userId, accountRowId, opts);
    const body: IncomeUpdateBody = {};
    if (patch.amount !== undefined) body.amount = patch.amount;
    if (patch.date !== undefined) body.date = patch.date;
    if (patch.currency !== undefined) body.currency = patch.currency;
    if (patch.categoryName !== undefined) {
      body.category_id = patch.categoryName === null ? null : await this.resolveIncomeCategory(userId, row, patch.categoryName);
    }
    if (patch.description !== undefined) body.description = patch.description;
    try {
      return { row, income: await this.deps.api.updateIncome(userId, row.externalId, incomeId, body) };
    } finally {
      await this.invalidate(userId, row);
    }
  }

  async deleteIncome(userId: string, accountRowId: string, incomeId: string, opts: { companyOnly: boolean }): Promise<AccountRow> {
    const row = await this.writableAccount(userId, accountRowId, opts);
    try {
      await this.deps.api.deleteIncome(userId, row.externalId, incomeId);
    } finally {
      await this.invalidate(userId, row);
    }
    return row;
  }

  async addShoppingItems(
    userId: string, accountRowId: string, listId: string | undefined, items: ShoppingItemInput[], opts: { companyOnly: boolean },
  ): Promise<{ row: AccountRow; list: ShoppingListWire }> {
    const row = await this.writableAccount(userId, accountRowId, opts);
    const key = randomUUID();
    const body = { ...(listId ? { list_id: listId } : {}), items };
    let list: ShoppingListWire;
    try {
      list = await this.deps.api.addShoppingItems(userId, row.externalId, body, key);
    } catch (err) {
      if (!(err instanceof AiBudgetApiError && err.status === 0)) throw err;
      list = await this.deps.api.addShoppingItems(userId, row.externalId, body, key);
    } finally {
      await this.invalidate(userId, row);
    }
    return { row, list };
  }

  async updateShoppingItem(
    userId: string, accountRowId: string, itemId: string, patch: ShoppingItemPatch, opts: { companyOnly: boolean },
  ): Promise<{ row: AccountRow; item: ShoppingItemWire }> {
    const row = await this.writableAccount(userId, accountRowId, opts);
    try {
      return { row, item: await this.deps.api.updateShoppingItem(userId, row.externalId, itemId, patch) };
    } finally {
      await this.invalidate(userId, row);
    }
  }

  async removeShoppingItem(userId: string, accountRowId: string, itemId: string, opts: { companyOnly: boolean }): Promise<AccountRow> {
    const row = await this.writableAccount(userId, accountRowId, opts);
    try {
      await this.deps.api.removeShoppingItem(userId, row.externalId, itemId);
    } finally {
      await this.invalidate(userId, row);
    }
    return row;
  }

  private async invalidate(userId: string, row: AccountRow): Promise<void> {
    try {
      await this.deps.live.invalidate(userId, row.id);
    } catch {
      logger.warn('AI Budget live cache invalidation failed', { userId });
    }
  }

  private async writableAccount(userId: string, accountRowId: string, opts: { companyOnly: boolean }): Promise<AccountRow> {
    const row = (await this.deps.repo.listAccounts(userId)).find((a) => a.id === accountRowId);
    if (!row || (opts.companyOnly && row.label !== 'company')) throw new AiBudgetWriteRefused('unknown_account');
    if (!isReadable(row)) throw new AiBudgetWriteRefused('inactive');
    if (row.access !== 'read_write') throw new AiBudgetWriteRefused('read_only');
    return row;
  }

  private async resolveIncomeCategory(userId: string, row: AccountRow, name: string): Promise<string> {
    const cats = (await this.deps.live.listCategories(userId, row)).filter((c) => c.type === 'income' && c.name !== null);
    const wanted = name.trim().toLowerCase();
    const hit = cats.find((c) => (c.name as string).trim().toLowerCase() === wanted);
    if (!hit) throw new AiBudgetWriteRefused('unknown_category', cats.map((c) => c.name as string));
    return hit.id;
  }
}
