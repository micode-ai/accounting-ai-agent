import { AiBudgetApiError } from '../ai-budget-errors';
import { AiBudgetWriteRefused } from '../ai-budget-expenses.service';
import { AiBudgetExtrasService, AiBudgetScopeMissing, INCOME_MAX_PAGES } from '../ai-budget-extras.service';
import { AI_BUDGET_SCOPES } from '../ai-budget.config';
import type { AccountRow } from '../ai-budget.repository';
import { InMemoryAiBudgetRepository } from './fakes';

const income = (id: string) => ({ id, amount: '10.00', currency: 'PLN', date: '2026-12-01', category_id: null, description: null });
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let repo: InMemoryAiBudgetRepository;
let live: { read: jest.Mock; listCategories: jest.Mock; invalidate: jest.Mock };
let api: Record<string, jest.Mock>;
let svc: AiBudgetExtrasService;
let company: AccountRow;
let priv: AccountRow;
let readOnly: AccountRow;

beforeEach(async () => {
  repo = new InMemoryAiBudgetRepository();
  repo.seedConnection('u1', { scope: AI_BUDGET_SCOPES });
  repo.seedAccount('u1', { externalId: 'b1', name: 'Firma', type: 'business', label: 'company', access: 'read_write' });
  repo.seedAccount('u1', { externalId: 'p1', name: 'Dom', type: 'personal', label: 'private', access: 'read_write' });
  repo.seedAccount('u1', { externalId: 'ro', name: 'Wspólne', type: 'shared', label: 'private', access: 'read' });
  [company, priv, readOnly] = await repo.listAccounts('u1');
  live = {
    // Pass-through: the cache itself is covered by the live service tests; here the key must name the read.
    read: jest.fn((_u: string, _a: AccountRow, filter: { kind: string }, load: () => Promise<unknown>) => {
      expect(typeof filter.kind).toBe('string');
      return load();
    }),
    listCategories: jest.fn().mockResolvedValue([
      { id: 'c-sal', name: 'Wynagrodzenie', type: 'income' },
      { id: 'c-food', name: 'Jedzenie', type: 'expense' },
    ]),
    invalidate: jest.fn().mockResolvedValue(undefined),
  };
  api = {
    listExpenses: jest.fn(), searchReceiptItems: jest.fn(), listProducts: jest.fn(), getProductPriceHistory: jest.fn(), listTags: jest.fn(),
    listProjects: jest.fn(), listIncomes: jest.fn(), getDebts: jest.fn(), listShoppingLists: jest.fn(), getShoppingList: jest.fn(),
    listSavingsGoals: jest.fn(), createIncome: jest.fn(), updateIncome: jest.fn(), deleteIncome: jest.fn(),
    addShoppingItems: jest.fn(), updateShoppingItem: jest.fn(), removeShoppingItem: jest.fn(),
  };
  svc = new AiBudgetExtrasService({ repo, live: live as never, api: api as never });
});

describe('requireScopes', () => {
  test('passes when the grant carries every needed scope', async () => {
    await expect(svc.requireScopes('u1', ['debts:read', 'shopping:write'])).resolves.toBeUndefined();
  });

  test('a grant from before the extension is refused with the missing scopes only', async () => {
    repo.seedConnection('u1', { scope: 'expenses:read expenses:write categories:read receipts:read' });
    await expect(svc.requireScopes('u1', ['expenses:read'])).resolves.toBeUndefined();
    const err = await svc.requireScopes('u1', ['expenses:read', 'debts:read']).catch((e) => e);
    expect(err).toBeInstanceOf(AiBudgetScopeMissing);
    expect((err as AiBudgetScopeMissing).scopes).toEqual(['debts:read']);
  });
});

describe('reads', () => {
  test('incomes page through the cursor and report truncation at the page cap', async () => {
    api.listIncomes.mockImplementation(async (_u, _a, q) => ({ data: [income(q.cursor ?? 'first')], next_cursor: `c${Math.random()}`, has_more: true }));
    const res = await svc.listIncomes('u1', company, { dateFrom: '2026-12-01', dateTo: '2026-12-31' });
    expect(api.listIncomes).toHaveBeenCalledTimes(INCOME_MAX_PAGES);
    expect(res.incomes).toHaveLength(INCOME_MAX_PAGES);
    expect(res.truncated).toBe(true);
    expect(api.listIncomes.mock.calls[0][2]).toEqual({ date_from: '2026-12-01', date_to: '2026-12-31', limit: 200 });
    expect(api.listIncomes.mock.calls[0][1]).toBe('b1');
  });

  test('incomes stop at the last page', async () => {
    api.listIncomes.mockResolvedValueOnce({ data: [income('a')], next_cursor: 'c2', has_more: true })
      .mockResolvedValueOnce({ data: [income('b')], next_cursor: null, has_more: false });
    const res = await svc.listIncomes('u1', priv, { dateFrom: '2026-12-01', dateTo: '2026-12-31' });
    expect(res).toEqual({ incomes: [income('a'), income('b')], truncated: false });
    expect(api.listIncomes.mock.calls[1][2].cursor).toBe('c2');
  });

  test('project expenses filter by project_id on the live expense list', async () => {
    api.listExpenses.mockResolvedValue({ data: [], next_cursor: null, has_more: false });
    await svc.listProjectExpenses('u1', company, { projectId: 'pr1', dateFrom: '2026-01-01' }, 3);
    expect(api.listExpenses).toHaveBeenCalledWith('u1', 'b1', { project_id: 'pr1', date_from: '2026-01-01', limit: 200 });
  });

  test('every read goes through the encrypted live cache, keyed by kind', async () => {
    api.getDebts.mockResolvedValue({ data: [], totals: [], encrypted_fields: [], total: 0 });
    api.listSavingsGoals.mockResolvedValue([]);
    await svc.getDebts('u1', priv, false);
    await svc.listSavingsGoals('u1', priv, true);
    expect(live.read.mock.calls.map((c) => c[2].kind)).toEqual(['debts', 'goals']);
  });

  test('income category names keep only income categories', async () => {
    expect([...(await svc.incomeCategoryNames('u1', company)).entries()]).toEqual([['c-sal', 'Wynagrodzenie']]);
  });
});

describe('writes', () => {
  const opts = { companyOnly: false };

  test('createIncome resolves the income category by name and invalidates the account cache', async () => {
    api.createIncome.mockResolvedValue(income('i1'));
    await svc.createIncome('u1', company.id, { amount: '100.00', date: '2026-12-01', categoryName: ' wynagrodzenie ' }, opts);
    const [, ext, body, key] = api.createIncome.mock.calls[0];
    expect(ext).toBe('b1');
    expect(body).toEqual({ amount: '100.00', date: '2026-12-01', category_id: 'c-sal' });
    expect(key).toMatch(UUID_V4);
    expect(live.invalidate).toHaveBeenCalledWith('u1', company.id);
  });

  test('an expense category is not an income category', async () => {
    const err = await svc.createIncome('u1', company.id, { amount: '1.00', date: '2026-12-01', categoryName: 'Jedzenie' }, opts).catch((e) => e);
    expect(err).toBeInstanceOf(AiBudgetWriteRefused);
    expect((err as AiBudgetWriteRefused).reason).toBe('unknown_category');
    expect((err as AiBudgetWriteRefused).available).toEqual(['Wynagrodzenie']);
    expect(api.createIncome).not.toHaveBeenCalled();
  });

  test('an unknown-outcome failure retries once with the same idempotency key', async () => {
    api.createIncome.mockRejectedValueOnce(new AiBudgetApiError(0, 'network')).mockResolvedValueOnce(income('i1'));
    await svc.createIncome('u1', company.id, { amount: '1.00', date: '2026-12-01' }, opts);
    expect(api.createIncome).toHaveBeenCalledTimes(2);
    expect(api.createIncome.mock.calls[0][3]).toBe(api.createIncome.mock.calls[1][3]);

    api.addShoppingItems.mockRejectedValueOnce(new AiBudgetApiError(0, 'timeout')).mockResolvedValueOnce({ id: 'l1', items: [] });
    await svc.addShoppingItems('u1', priv.id, undefined, [{ label: 'Mleko' }], opts);
    expect(api.addShoppingItems).toHaveBeenCalledTimes(2);
    expect(api.addShoppingItems.mock.calls[0][3]).toBe(api.addShoppingItems.mock.calls[1][3]);
    expect(api.addShoppingItems.mock.calls[0][2]).toEqual({ items: [{ label: 'Mleko' }] });
  });

  test('a create that gets no answer twice still invalidates the cache (it may have landed)', async () => {
    api.createIncome.mockRejectedValue(new AiBudgetApiError(0, 'timeout'));
    await expect(svc.createIncome('u1', company.id, { amount: '1.00', date: '2026-12-01' }, opts)).rejects.toMatchObject({ status: 0 });
    expect(api.createIncome).toHaveBeenCalledTimes(2);
    expect(live.invalidate).toHaveBeenCalledWith('u1', company.id);
  });

  test('a definite refusal is not retried', async () => {
    api.createIncome.mockRejectedValue(new AiBudgetApiError(422, 'validation_failed'));
    await expect(svc.createIncome('u1', company.id, { amount: '1.00', date: '2026-12-01' }, opts)).rejects.toMatchObject({ code: 'validation_failed' });
    expect(api.createIncome).toHaveBeenCalledTimes(1);
  });

  test('company-only (shared chat) refuses any non-company account without calling AI Budget', async () => {
    for (const run of [
      () => svc.createIncome('u1', priv.id, { amount: '1.00', date: '2026-12-01' }, { companyOnly: true }),
      () => svc.deleteIncome('u1', priv.id, 'i1', { companyOnly: true }),
      () => svc.addShoppingItems('u1', priv.id, undefined, [{ label: 'x' }], { companyOnly: true }),
      () => svc.updateShoppingItem('u1', priv.id, 'it1', { checked: true }, { companyOnly: true }),
      () => svc.removeShoppingItem('u1', priv.id, 'it1', { companyOnly: true }),
    ]) {
      await expect(run()).rejects.toMatchObject({ reason: 'unknown_account' });
    }
    for (const fn of Object.values(api)) expect(fn).not.toHaveBeenCalled();
  });

  test('read-only and inactive accounts are refused', async () => {
    await expect(svc.removeShoppingItem('u1', readOnly.id, 'it1', opts)).rejects.toMatchObject({ reason: 'read_only' });
    repo.seedAccount('u1', { externalId: 'gone', name: '', type: '', label: 'private', active: false, access: 'read_write' });
    const gone = (await repo.listAccounts('u1')).find((a) => a.externalId === 'gone')!;
    await expect(svc.deleteIncome('u1', gone.id, 'i1', opts)).rejects.toMatchObject({ reason: 'inactive' });
    await expect(svc.deleteIncome('u1', 'no-such-row', 'i1', opts)).rejects.toMatchObject({ reason: 'unknown_account' });
  });

  test('a failed write still invalidates the cache (the outcome may have landed)', async () => {
    api.deleteIncome.mockRejectedValue(new AiBudgetApiError(500, 'internal'));
    await expect(svc.deleteIncome('u1', company.id, 'i1', opts)).rejects.toBeInstanceOf(AiBudgetApiError);
    expect(live.invalidate).toHaveBeenCalledWith('u1', company.id);
  });

  test('updateIncome: null clears the category, absent fields are not sent', async () => {
    api.updateIncome.mockResolvedValue(income('i1'));
    await svc.updateIncome('u1', company.id, 'i1', { categoryName: null, description: 'Faktura 12/2026' }, opts);
    expect(api.updateIncome.mock.calls[0][3]).toEqual({ category_id: null, description: 'Faktura 12/2026' });
  });
});
