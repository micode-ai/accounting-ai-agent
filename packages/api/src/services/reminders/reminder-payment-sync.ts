import type { PrismaClient } from '@prisma/client';
import { logger } from '../../utils/logger';
import { ruleGroupOf, taxPeriodOf } from '../tax-calendar.service';
import type { TaxCalendarService } from '../tax-calendar.service';
import type { AiBudgetAccountsService } from '../ai-budget/ai-budget-accounts.service';
import type { AiBudgetRepository } from '../ai-budget/ai-budget.repository';
import { matchTaxPayments, MatchableDeadline, MatchableExpense, PaymentMatch } from './payment-matcher';
import type { RemindersService } from './reminders.service';
import type { PaymentEvidence, ReminderScope } from './reminders.types';

export interface ReminderPaymentSyncDeps {
  prisma: PrismaClient;
  taxCalendar: Pick<TaxCalendarService, 'getDeadlines'>;
  reminders: Pick<RemindersService, 'resolveScope'>;
  accounts: Pick<AiBudgetAccountsService, 'getCompanyAccount'>;
  repo: Pick<AiBudgetRepository, 'listMirrorExpenses' | 'listActiveConnections'>;
  now?: () => Date;
}

const DEADLINES_BACK_DAYS = 60;
const DEADLINES_AHEAD_DAYS = 30;
/** The matcher looks up to 35 days before a deadline */
const EXPENSE_BACK_DAYS = 40;
const EVIDENCE_TEXT_MAX = 140;
/**
 * Deadlines this far before the write window still compete for the oldest expenses
 * (expense reach + matcher look-ahead) but are never written.
 */
const ABSORB_BACK_DAYS = DEADLINES_BACK_DAYS + EXPENSE_BACK_DAYS + 30;

const pad = (n: number) => String(n).padStart(2, '0');
const localStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDayAsUtc = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
const shiftLocal = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

const errMsg = (e: unknown) => (e as Error)?.message ?? 'unknown';

type StatusRow = { itemKey: string; status: string; dismissedExpenseIds?: string[]; evidence?: unknown };

const isClosed = (status: string) => status === 'done' || status === 'paid';

/** Marks tax deadlines paid/suggested from the AI Budget company-account mirror. */
export class ReminderPaymentSync {
  private readonly prisma: any;
  private readonly now: () => Date;

  constructor(private readonly deps: ReminderPaymentSyncDeps) {
    this.prisma = deps.prisma;
    this.now = deps.now ?? (() => new Date());
  }

  async runForUser(userId: string, now: Date = this.now()): Promise<{ paid: number; suggested: number }> {
    const scope = await this.deps.reminders.resolveScope(userId);
    return this.runScope(scope, [userId], now);
  }

  async runForAllConnected(now: Date = this.now()): Promise<void> {
    const connections = await this.deps.repo.listActiveConnections();
    const done = new Set<string>();
    for (const conn of connections) {
      try {
        const scope = await this.deps.reminders.resolveScope(conn.userId);
        const id = `${scope.type}:${scope.id}`;
        if (done.has(id)) continue;
        done.add(id);
        await this.runScope(scope, [conn.userId], now);
      } catch (err) {
        logger.warn('[ReminderPaymentSync] Scope run failed', { userId: conn.userId, error: errMsg(err) });
      }
    }
  }

  private async memberIds(scope: ReminderScope, userId: string): Promise<string[]> {
    if (scope.type !== 'organization') return [userId];
    const members = await this.prisma.user.findMany({
      where: { organizationId: scope.id, orgMembershipStatus: 'active' },
      select: { id: true },
    });
    return members.map((m: { id: string }) => m.id);
  }

  private async runScope(scope: ReminderScope, userIds: string[], now: Date): Promise<{ paid: number; suggested: number }> {
    const members = await this.memberIds(scope, userIds[0]);
    const result = { paid: 0, suggested: 0 };

    const expenses = await this.collectExpenses(members, now);
    if (expenses.length === 0) return result;

    const [rows, optOuts] = await Promise.all([
      this.prisma.reminderStatus.findMany({ where: { scopeType: scope.type, scopeId: scope.id } }),
      this.prisma.reminderRuleOptOut.findMany({ where: { scopeType: scope.type, scopeId: scope.id } }),
    ]);
    const rowByKey = new Map<string, StatusRow>((rows as StatusRow[]).map((r) => [r.itemKey, r]));
    const optedOut = new Set<string>((optOuts as { ruleGroup: string }[]).map((o) => o.ruleGroup));

    const blocked = new Map<string, Set<string>>();
    // An expense already serving as evidence (from any earlier run) never satisfies a second deadline.
    const usedExpenses = new Set<string>();
    for (const r of rows as StatusRow[]) {
      if (r.dismissedExpenseIds?.length) blocked.set(r.itemKey, new Set(r.dismissedExpenseIds));
      const ev = r.evidence as Partial<PaymentEvidence> | null | undefined;
      if ((r.status === 'paid' || r.status === 'suggested') && ev?.accountId && ev.externalId) {
        usedExpenses.add(`${ev.accountId}:${ev.externalId}`);
      }
    }

    const { open, closed } = this.collectDeadlines(now, optedOut, rowByKey);
    if (open.length === 0) return result;

    // Closed deadlines compete for payments but are never written: a payment nearest
    // an already-closed deadline is not handed to the next month's one.
    const matches = matchTaxPayments(open, expenses, blocked, { closed, usedExpenses });
    for (const match of matches) {
      const applied = await this.apply(scope, match, rowByKey.get(match.key));
      if (applied) result[match.status] += 1;
    }
    if (result.paid + result.suggested > 0) {
      logger.info('[ReminderPaymentSync] Applied matches', { scope: `${scope.type}:${scope.id}`, ...result });
    }
    return result;
  }

  private collectDeadlines(
    now: Date,
    optedOut: Set<string>,
    rowByKey: Map<string, StatusRow>,
  ): { open: MatchableDeadline[]; closed: MatchableDeadline[] } {
    const absorbFrom = localStr(shiftLocal(now, -ABSORB_BACK_DAYS));
    const from = localStr(shiftLocal(now, -DEADLINES_BACK_DAYS));
    const to = localStr(shiftLocal(now, DEADLINES_AHEAD_DAYS));
    const start = shiftLocal(now, -ABSORB_BACK_DAYS);
    const end = shiftLocal(now, DEADLINES_AHEAD_DAYS);
    const seen = new Set<string>();
    const open: MatchableDeadline[] = [];
    const closed: MatchableDeadline[] = [];
    // Start one month early: shifted deadlines can land in the month after their rule month.
    let y = start.getFullYear();
    let m = start.getMonth(); // 0-based == previous month in 1-based terms
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    for (; y * 12 + m <= end.getFullYear() * 12 + end.getMonth() + 1; ) {
      for (const d of this.deps.taxCalendar.getDeadlines({ year: y, month: m }, 'en')) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const date = localStr(d.date);
        if (date < absorbFrom || date > to) continue;
        if (optedOut.has(ruleGroupOf(d.ruleKey))) continue;
        const row = rowByKey.get(d.id);
        const item = { key: d.id, ruleKey: d.ruleKey, date: localDayAsUtc(d.date), period: taxPeriodOf(d) };
        (date < from || (row && isClosed(row.status)) ? closed : open).push(item);
      }
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
    return { open, closed };
  }

  private async collectExpenses(userIds: string[], now: Date): Promise<MatchableExpense[]> {
    const from = localStr(shiftLocal(now, -(DEADLINES_BACK_DAYS + EXPENSE_BACK_DAYS)));
    const to = localStr(shiftLocal(now, 1));
    const seen = new Set<string>();
    const out: MatchableExpense[] = [];
    for (const userId of userIds) {
      const account = await this.deps.accounts.getCompanyAccount(userId);
      if (!account) continue;
      for (const e of await this.deps.repo.listMirrorExpenses(account.id, from, to)) {
        const id = `${e.accountId}:${e.externalId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const [yy, mm, dd] = e.date.split('-').map(Number);
        out.push({
          accountId: e.accountId,
          externalId: e.externalId,
          amount: e.amount,
          currency: e.currency,
          date: new Date(Date.UTC(yy, mm - 1, dd)),
          text: [e.merchant, e.description].filter(Boolean).join(' '),
        });
      }
    }
    return out;
  }

  private evidenceOf(e: MatchableExpense): PaymentEvidence {
    return {
      accountId: e.accountId,
      externalId: e.externalId,
      amount: e.amount,
      currency: e.currency,
      date: e.date.toISOString().slice(0, 10),
      text: e.text.slice(0, EVIDENCE_TEXT_MAX),
    };
  }

  /** Returns true when a row was written. */
  private async apply(scope: ReminderScope, match: PaymentMatch, existing: StatusRow | undefined): Promise<boolean> {
    const evidence = this.evidenceOf(match.expense);
    const base = { scopeType: scope.type, scopeId: scope.id, itemKey: match.key };
    const data = { status: match.status, source: 'ai_budget', evidence, setByUserId: null };
    if (!existing) {
      try {
        await this.prisma.reminderStatus.create({ data: { ...base, ...data } });
        return true;
      } catch (err) {
        // Another run (sync hook vs daily) created the row first
        if ((err as { code?: string })?.code === 'P2002') return false;
        throw err;
      }
    }
    // Guarded writes: a user changing the row since it was read must win.
    if (existing.status === 'open') {
      // A row kept only to remember dismissed ids behaves like "no row".
      const res = await this.prisma.reminderStatus.updateMany({ where: { ...base, status: 'open' }, data });
      return res.count > 0;
    }
    if (existing.status === 'suggested' && match.status === 'paid') {
      const res = await this.prisma.reminderStatus.updateMany({ where: { ...base, status: 'suggested' }, data });
      return res.count > 0;
    }
    return false;
  }
}
