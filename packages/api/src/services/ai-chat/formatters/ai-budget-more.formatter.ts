/**
 * AI Budget formatter for receipt lines, prices, tags, projects, incomes, debts, shopping lists and savings goals.
 * Same rules as `ai-budget.formatter.ts`: every section starts with the account's label tag, totals are per account
 * and per currency (never summed across labels or currencies), and every third-party string (merchants, product
 * names, descriptions, contact names, list and goal names) goes through `untrustedText`. Ids appear only in
 * backticks, for tool calls.
 */

import { getAiBudgetTranslations, Locale } from '../../../i18n';
import { toCents } from '../../ai-budget/ai-budget.domain';
import type { AccountRow } from '../../ai-budget/ai-budget.repository';
import type {
  DebtSummaryWire, PublicExpenseWire, PublicIncomeWire, ProductListWire, ProductPriceHistoryWire, ProjectListWire,
  ReceiptItemSearchWire, SavingsGoalWire, ShoppingItemWire, ShoppingListSummaryWire, ShoppingListWire, TagListWire,
} from '../../ai-budget/ai-budget.types';
import { accountName, fill, formatMoney, labelTag, untrustedText } from './ai-budget.formatter';

type Tr = ReturnType<typeof getAiBudgetTranslations>;

const more = (locale: Locale) => getAiBudgetTranslations(locale).more;
const txt = (v: string | null | undefined, max = 120): string | null => untrustedText(v ?? null, max);
/** Server fields are still checked before they reach the model: a date, an id for backticks, a known enum value. */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: string | null | undefined): string => (v && DATE_RE.test(v) ? v : '—');
const id = (v: string): string => (/^[\w-]{1,64}$/.test(v) ? ` \`${v}\`` : '');
const known = (map: Record<string, string>, v: string): string => (Object.prototype.hasOwnProperty.call(map, v) ? map[v] : '—');

/** A decimal string from AI Budget → "12.50 PLN" (exact, via cents). */
export function money(decimal: string, currency: string): string {
  return formatMoney(toCents(decimal), currency);
}

/** "3.000" → "3", "0.500" → "0.5". */
function qty(decimal: string): string {
  const n = Number(decimal);
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '—';
}

export function accountHeading(a: AccountRow, locale: Locale): string {
  return `### ${labelTag(a.label, locale)} ${accountName(a.name, locale)}`;
}

function sumByCurrency(rows: { amount: string; currency: string }[]): string {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.currency.toUpperCase(), (m.get(r.currency.toUpperCase()) ?? 0) + toCents(r.amount));
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([c, cents]) => formatMoney(cents, c)).join(' · ');
}

// ---- receipt lines and prices ----

export function formatReceiptItems(r: ReceiptItemSearchWire, search: string, locale: Locale): string {
  const t = more(locale);
  const s = txt(search, 60) ?? '';
  if (r.data.length === 0) return fill(t.itemsNone, { search: s });
  const out = [`**${fill(t.itemsHeader, { search: s })}**`];
  for (const total of r.totals) {
    out.push(`- ${fill(t.itemsTotal, { amount: money(total.paid, total.currency), lines: total.lines, quantity: qty(total.quantity) })}`);
  }
  if (r.totals_truncated) out.push(`> ${t.itemsTotalsTruncated}`);
  out.push('');
  for (const i of r.data) {
    const parts = [day(i.date), txt(i.description, 80) ?? '—', `${qty(i.quantity)} × ${money(i.unit_price, i.currency)}`, money(i.paid, i.currency)];
    const merchant = txt(i.merchant, 60);
    if (merchant) parts.push(merchant);
    if (toCents(i.line_discount) > 0) parts.push(`−${money(i.line_discount, i.currency)}`);
    out.push(`- ${parts.join(' · ')}`);
  }
  if (r.has_more) out.push(`> ${t.itemsMore}`);
  return out.join('\n');
}

export function formatProducts(r: ProductListWire, locale: Locale): string {
  const t = more(locale);
  if (r.data.length === 0) return t.productsNone;
  const out = [`**${t.productsHeader}**`];
  for (const p of r.data.slice(0, 50)) {
    out.push(`- ${fill(t.productLine, { product: txt(p.product, 100) ?? '—', count: p.purchase_count, date: day(p.last_bought) })}`);
  }
  const shown = Math.min(r.data.length, 50);
  if (r.total > shown) out.push(`> ${fill(t.productsMore, { shown, total: r.total })}`);
  return out.join('\n');
}

export function formatPriceHistory(r: ProductPriceHistoryWire, locale: Locale): string {
  const t = more(locale);
  const out = [`**${fill(t.priceHeader, { product: txt(r.product, 100) ?? '', count: r.purchase_count })}**`, '', `${t.priceStores}:`];
  for (const s of r.stores) out.push(`- ${txt(s.merchant, 60) ?? '—'}: ${money(s.latest_price, r.currency)} (${day(s.latest_date)})`);
  out.push('', `${t.pricePoints}:`);
  for (const p of r.price_points.slice(-15).reverse()) {
    const paid = p.paid_unit_price && p.paid_unit_price !== p.unit_price ? ` (${fill(t.paidAfterDiscount, { amount: money(p.paid_unit_price, r.currency) })})` : '';
    out.push(`- ${day(p.date)} · ${txt(p.merchant, 60) ?? '—'} · ${money(p.unit_price, r.currency)}${paid}`);
  }
  if (r.price_points_truncated) out.push(`> ${t.pricePointsTruncated}`);
  return out.join('\n');
}

// ---- tags and projects ----

export function formatProjectsAndTags(projects: ProjectListWire, tags: TagListWire, locale: Locale): string {
  const t = more(locale);
  const enc = getAiBudgetTranslations(locale).encryptedField;
  const out = [`**${t.projectsHeader}**`];
  if (projects.data.length === 0) out.push(t.projectsNone);
  for (const p of projects.data) {
    const parts = [txt(p.name, 80) ?? enc];
    if (p.start_date || p.end_date) parts.push(`${p.start_date ? day(p.start_date) : '…'} – ${p.end_date ? day(p.end_date) : '…'}`);
    if (p.budget && p.currency) parts.push(fill(t.projectBudget, { amount: money(p.budget, p.currency) }));
    if (p.archived) parts.push(t.archived);
    out.push(`- ${parts.join(' · ')}`);
  }
  out.push('', `**${t.tagsHeader}**`);
  if (tags.data.length === 0) out.push(t.tagsNone);
  else out.push(tags.data.slice(0, 50).map((g) => `${txt(g.name, 40) ?? enc} (${fill(t.tagUsage, { count: g.usage_count })})`).join(', '));
  return out.join('\n');
}

/** Spending of one project: debts and bill shares owed back are not spending. */
export function formatProjectExpenses(
  project: { name: string | null; budget: string | null; currency: string | null },
  expenses: PublicExpenseWire[], truncated: boolean, limit: number, locale: Locale,
): string {
  const t = more(locale);
  const base = getAiBudgetTranslations(locale);
  const name = txt(project.name, 80) ?? base.encryptedField;
  const spending = expenses.filter((e) => !e.is_debt && !e.is_split_receivable);
  const out = [`**${fill(t.projectExpensesHeader, { name })}**`];
  if (spending.length === 0) out.push(base.noExpenses);
  else out.push(fill(t.projectSpent, { amount: sumByCurrency(spending) }));
  if (project.budget && project.currency) {
    const spentSame = spending.filter((e) => e.currency.toUpperCase() === project.currency!.toUpperCase());
    const left = toCents(project.budget) - spentSame.reduce((n, e) => n + toCents(e.amount), 0);
    out.push(fill(t.projectBudgetLeft, { budget: money(project.budget, project.currency), left: formatMoney(left, project.currency) }));
  }
  out.push('');
  for (const e of spending.slice(0, limit)) {
    const parts = [day(e.date), money(e.amount, e.currency), txt(e.merchant, 80) ?? base.encryptedField];
    const d = txt(e.description);
    if (d) parts.push(d);
    out.push(`- ${parts.join(' · ')}`);
  }
  if (spending.length > limit) out.push(`> ${fill(base.showing, { shown: limit, total: spending.length })}`);
  if (truncated) out.push(`> ${base.truncated}`);
  return out.join('\n');
}

// ---- incomes ----

export function incomeSummary(i: PublicIncomeWire, a: AccountRow, locale: Locale): string {
  const parts = [`${labelTag(a.label, locale)} ${accountName(a.name, locale)}`, day(i.date), money(i.amount, i.currency)];
  const d = txt(i.description);
  if (d) parts.push(d);
  return parts.join(' · ') + id(i.id);
}

export function formatIncomes(
  sections: Array<{ account: AccountRow; incomes: PublicIncomeWire[]; truncated: boolean; categories: Map<string, string | null> }>,
  range: { from: string; to: string }, limit: number, locale: Locale,
): string {
  const t = more(locale);
  const base = getAiBudgetTranslations(locale);
  const out = [`## ${fill(t.incomesHeader, range)}`];
  for (const s of sections) {
    out.push('', accountHeading(s.account, locale));
    if (s.incomes.length === 0) {
      out.push(t.incomesNone);
      continue;
    }
    out.push(`**${base.totalsHeader}:** ${sumByCurrency(s.incomes)}`);
    for (const i of s.incomes.slice(0, limit)) {
      const parts = [day(i.date), money(i.amount, i.currency)];
      const d = txt(i.description);
      if (d) parts.push(d);
      if (i.category_id) {
        const c = s.categories.get(i.category_id);
        parts.push(c === null ? base.encryptedField : txt(c ?? null, 60) ?? base.uncategorized);
      }
      out.push(`- ${parts.join(' · ')}${id(i.id)}`);
    }
    if (s.incomes.length > limit) out.push(`> ${fill(t.incomesShowing, { shown: limit, total: s.incomes.length })}`);
    if (s.truncated) out.push(`> ${t.incomesTruncated}`);
  }
  return out.join('\n');
}

// ---- debts ----

export function formatDebts(sections: Array<{ account: AccountRow; debts: DebtSummaryWire }>, locale: Locale, opts: { hideNames?: boolean } = {}): string {
  const t = more(locale);
  const out = [`## ${t.debtsHeader}`];
  for (const { account, debts } of sections) {
    out.push('', accountHeading(account, locale));
    for (const tot of debts.totals) {
      out.push(`**${fill(t.debtTotals, { lent: money(tot.lent_remaining, tot.currency), borrowed: money(tot.borrowed_remaining, tot.currency) })}**`);
    }
    if (debts.data.length === 0) {
      out.push(t.debtsNone);
      continue;
    }
    for (const d of debts.data.slice(0, 50)) {
      const parts = [
        d.direction === 'lent' ? t.debtLent : t.debtBorrowed,
        ...(opts.hideNames ? [] : [txt(d.contact_name, 60) ?? t.unknownPerson]),
        fill(t.debtRemaining, { remaining: money(d.remaining, d.currency), amount: money(d.amount, d.currency) }),
        known(t.debtStatus as Record<string, string>, d.status),
        day(d.date),
      ];
      if (d.due_date) parts.push(fill(t.debtDue, { date: day(d.due_date) }));
      const desc = txt(d.description, 80);
      if (desc) parts.push(desc);
      out.push(`- ${parts.join(' · ')}`);
    }
    const shown = Math.min(debts.data.length, 50);
    if (debts.total > shown) out.push(`> ${fill(t.debtsMore, { shown, total: debts.total })}`);
  }
  return out.join('\n');
}

// ---- shopping lists ----

function shoppingItems(list: ShoppingListWire, currency: string, t: Tr['more']): string[] {
  const out = [`**${fill(t.shoppingItemsHeader, { name: txt(list.name, 60) ?? '' })}**`];
  if (list.items.length === 0) out.push(t.shoppingEmpty);
  for (const i of list.items) {
    const parts = [`${i.checked ? '~~' : ''}${txt(i.label, 80) ?? '—'}${i.checked ? '~~' : ''}`];
    if (Number(i.quantity) !== 1) parts.push(`× ${qty(i.quantity)}`);
    if (i.unit_price && currency) parts.push(money(i.unit_price, currency));
    const note = txt(i.note, 80);
    if (note) parts.push(note);
    if (i.checked) parts.push(t.shoppingBought);
    out.push(`- ${parts.join(' · ')}${id(i.id)}`);
  }
  if (list.items_truncated) out.push(`> ${t.shoppingTruncated}`);
  return out;
}

export function formatShopping(
  sections: Array<{ account: AccountRow; lists: ShoppingListSummaryWire[]; shown: ShoppingListWire | null }>, locale: Locale,
): string {
  const t = more(locale);
  const out = [`## ${t.shoppingHeader}`];
  for (const s of sections) {
    out.push('', accountHeading(s.account, locale));
    if (s.lists.length === 0) {
      out.push(t.shoppingNone);
      continue;
    }
    for (const l of s.lists) {
      out.push(`- ${fill(t.shoppingListLine, {
        name: txt(l.name, 60) ?? '—', default: l.is_default ? t.shoppingDefault : '',
        open: l.items_total - l.items_checked, checked: l.items_checked,
      })}${id(l.id)}`);
    }
    if (s.shown) out.push('', ...shoppingItems(s.shown, s.account.currency, t));
  }
  return out.join('\n');
}

export function formatShoppingAdded(a: AccountRow, list: ShoppingListWire, labels: string[], locale: Locale): string {
  const t = more(locale);
  const items = labels.map((l) => txt(l, 80)).filter(Boolean).join(', ');
  return `${labelTag(a.label, locale)} ${fill(t.shoppingAdded, { name: txt(list.name, 60) ?? '', items })}\n\n${shoppingItems(list, a.currency, t).join('\n')}`;
}

export function formatShoppingItemUpdated(a: AccountRow, item: ShoppingItemWire, checkedChanged: boolean, locale: Locale): string {
  const t = more(locale);
  const label = txt(item.label, 80) ?? '';
  const msg = checkedChanged ? (item.checked ? t.shoppingItemChecked : t.shoppingItemUnchecked) : t.shoppingItemUpdated;
  return `${labelTag(a.label, locale)} ${fill(msg, { label })}`;
}

// ---- savings goals ----

export function formatGoals(sections: Array<{ account: AccountRow; goals: SavingsGoalWire[] }>, locale: Locale): string {
  const t = more(locale);
  const out = [`## ${t.goalsHeader}`];
  for (const { account, goals } of sections) {
    out.push('', accountHeading(account, locale));
    if (goals.length === 0) {
      out.push(t.goalsNone);
      continue;
    }
    for (const g of goals) {
      const line = fill(t.goalLine, {
        name: txt(g.name, 60) ?? '—', saved: money(g.saved, g.currency), target: money(g.target, g.currency),
        pct: g.progress_pct, remaining: money(g.remaining, g.currency), deadline: day(g.deadline),
      });
      const status = g.status !== 'active' ? ` · ${known(t.goalStatus as Record<string, string>, g.status)}` : '';
      out.push(`- ${line}${status}`);
    }
  }
  return out.join('\n');
}
