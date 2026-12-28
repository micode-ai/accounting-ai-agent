// Wire types mirror AI Budget's public API (snake_case); domain types are camelCase.

export type AiBudgetLabel = 'company' | 'other_business' | 'private';
export type AiBudgetLabelSource = 'auto' | 'manual';

export interface PublicExpenseWire {
  id: string;
  amount: string;
  currency: string;
  date: string;
  category_id: string | null;
  description: string | null;
  merchant: string | null;
  category_splits: { category_id: string; amount: string }[];
  is_debt: boolean;
  is_split_receivable: boolean;
  updated_at: string;
  encrypted_fields: string[];
}

/**
 * name/type/base_currency are null when reason === 'role' (AI Budget hides them
 * once the grantor is no longer a member). Such an account is inactive, never
 * labelled company and shown as unavailable.
 */
export interface RemoteAccount {
  id: string;
  name: string | null;
  type: string | null;
  base_currency: string | null;
  access: 'read' | 'read_write';
  active: boolean;
  reason: 'role' | 'encrypted' | 'archived' | null;
}

export interface RemoteCategory {
  id: string;
  name: string | null;
  type: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
  account_ids: string[];
}

/** total is in major units, 2 dp. */
export interface CurrencyTotal {
  currency: string;
  total: number;
}

// ---- Extended public API (receipt lines, prices, tags, projects, incomes, debts, shopping, goals) ----
// Shapes of AI Budget's `public-read-extended.views.ts` and income DTOs. Amounts are decimal strings.

export interface ReceiptItemWire {
  id: string; expense_id: string; date: string; merchant: string | null; description: string; product: string | null;
  quantity: string; unit_price: string; total_price: string; line_discount: string; paid: string; currency: string;
}
export interface ReceiptItemSearchWire {
  data: ReceiptItemWire[];
  next_cursor: string | null;
  has_more: boolean;
  totals: Array<{ currency: string; paid: string; quantity: string; lines: number }>;
  totals_truncated: boolean;
}

export interface ProductListWire { data: Array<{ product: string; purchase_count: number; last_bought: string }>; total: number }
export interface ProductPriceHistoryWire {
  product: string;
  currency: string;
  purchase_count: number;
  stores: Array<{ merchant: string; latest_price: string; latest_date: string }>;
  price_points: Array<{ date: string; merchant: string; unit_price: string; paid_unit_price: string | null }>;
  price_points_truncated: boolean;
}

export interface TagListWire { data: Array<{ id: string; name: string | null; usage_count: number }>; encrypted_fields: string[] }
export interface ProjectListWire {
  data: Array<{
    id: string; name: string | null; start_date: string | null; end_date: string | null;
    budget: string | null; currency: string | null; archived: boolean;
  }>;
  encrypted_fields: string[];
}

export interface PublicIncomeWire {
  id: string; amount: string; currency: string; date: string; category_id: string | null;
  description: string | null; notes?: string | null; project_id?: string | null; updated_at?: string; encrypted_fields?: string[];
}
export interface IncomePageWire { data: PublicIncomeWire[]; next_cursor: string | null; has_more: boolean }

export interface DebtWire {
  id: string; direction: 'lent' | 'borrowed'; contact_name: string | null; description: string | null;
  amount: string; repaid: string; remaining: string; currency: string; status: 'active' | 'paid' | 'overdue';
  date: string; due_date: string | null;
}
export interface DebtSummaryWire {
  data: DebtWire[];
  totals: Array<{ currency: string; lent_remaining: string; borrowed_remaining: string }>;
  encrypted_fields: string[];
  total: number;
}

export interface ShoppingListSummaryWire {
  id: string; name: string; is_default: boolean; archived: boolean; budget_cap: string | null; items_total: number; items_checked: number;
}
export interface ShoppingListWire {
  id: string; name: string; is_default: boolean; archived: boolean; budget_cap: string | null;
  items: Array<{ id: string; label: string; product: string | null; quantity: string; unit_price: string | null; note: string | null; checked: boolean }>;
  items_total: number;
  items_truncated: boolean;
}
export interface ShoppingItemWire { id: string; label: string; quantity: string; unit_price: string | null; note: string | null; checked: boolean }

export interface SavingsGoalWire {
  id: string; name: string; target: string; saved: string; remaining: string; progress_pct: number;
  currency: string; deadline: string; status: string;
}
