export type ReminderScope = { type: 'user' | 'organization'; id: string };

export type ReminderItemStatus = 'open' | 'done' | 'paid' | 'suggested';

export interface PaymentEvidence {
  accountId: string;
  externalId: string;
  amount: string;
  currency: string;
  date: string;
  text: string;
}

export interface ReminderItem {
  key: string;
  kind: 'tax' | 'custom' | 'wfirma_term';
  ruleGroup?: string;
  title: string;
  description?: string;
  /** YYYY-MM-DD */
  date: string;
  daysUntil: number;
  urgency: 'overdue' | 'urgent' | 'soon' | 'normal';
  status: ReminderItemStatus;
  statusSource?: 'manual' | 'ai_budget';
  evidence?: PaymentEvidence;
  canOptOut: boolean;
  customId?: string;
  /** Custom reminders only: the stored anchor date (YYYY-MM-DD); `date` is the occurrence */
  customDate?: string;
  repeat?: 'none' | 'monthly';
}

export interface RemindersList {
  items: ReminderItem[];
  hidden: { ruleGroup: string; label: string }[];
  hints: { key: 'not-vat-payer' }[];
}

export interface CustomReminderInput {
  title: string;
  note?: string;
  /** YYYY-MM-DD */
  date: string;
  repeat?: 'none' | 'monthly';
}

/** Maps to HTTP 404 */
export class ReminderNotFoundError extends Error {
  constructor(message = 'Reminder not found') {
    super(message);
    this.name = 'ReminderNotFoundError';
  }
}

/** Maps to HTTP 400 */
export class ReminderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReminderValidationError';
  }
}
