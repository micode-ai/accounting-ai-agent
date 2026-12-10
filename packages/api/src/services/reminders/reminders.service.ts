import { Prisma, PrismaClient } from '@prisma/client';
import { Locale } from '../../i18n';
import { logger } from '../../utils/logger';
import { RULE_GROUPS, ruleGroupOf } from '../tax-calendar.service';
import type { TaxDeadline, TaxDeadlineFilters } from '../../types/tax-calendar.types';
import { expandOccurrences } from './custom-occurrences';
import {
  CustomReminderInput,
  PaymentEvidence,
  ReminderItem,
  ReminderItemStatus,
  ReminderNotFoundError,
  ReminderScope,
  ReminderValidationError,
  RemindersList,
} from './reminders.types';

export interface RemindersDeps {
  prisma: PrismaClient;
  taxCalendar: { getDeadlines(filters: TaxDeadlineFilters, locale: Locale): TaxDeadline[] };
  wfirmaFactory: {
    hasUserCredentials(userId: string): Promise<boolean>;
    getServiceForUser(userId: string): Promise<any>;
  };
  now?: () => Date;
}

const DAY_MS = 86_400_000;
const TAX_KEY = /^([a-z0-9-]+)-(\d{4})-(\d{2})-\d{2}$/;
const TERM_KEY = /^wfirma-term:([^:\s]+):(\d{4}-\d{2}-\d{2})$/;
const CUSTOM_KEY = /^custom:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HINT_KEYS = ['not-vat-payer'];
/** wFirma terms + vatPayer are cached per user and window: two live calls per list otherwise */
const WFIRMA_CACHE_TTL_MS = 10 * 60_000;
const WFIRMA_CACHE_MAX = 1000;

type WfirmaData = { terms: any[]; vatPayer?: boolean };

const pad = (n: number) => String(n).padStart(2, '0');
const localStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const utcStr = (d: Date) => d.toISOString().slice(0, 10);
const utcOf = (s: string) => new Date(`${s}T00:00:00.000Z`);

function parseIsoDate(s: string): Date | null {
  if (!ISO_DATE.test(s)) return null;
  const d = utcOf(s);
  return Number.isNaN(d.getTime()) || utcStr(d) !== s ? null : d;
}

function daysBetween(todayStr: string, dateStr: string): number {
  return Math.round((utcOf(dateStr).getTime() - utcOf(todayStr).getTime()) / DAY_MS);
}

function urgencyOf(daysUntil: number): ReminderItem['urgency'] {
  if (daysUntil < 0) return 'overdue';
  if (daysUntil <= 3) return 'urgent';
  if (daysUntil <= 7) return 'soon';
  return 'normal';
}

type StatusRow = {
  itemKey: string;
  status: string;
  source: string;
  evidence: unknown;
  dismissedExpenseIds?: string[];
};

export class RemindersService {
  private readonly prisma: any;
  private readonly now: () => Date;
  private readonly wfirmaCache = new Map<string, { expiresAt: number; value: WfirmaData }>();

  constructor(private readonly deps: RemindersDeps) {
    this.prisma = deps.prisma;
    this.now = deps.now ?? (() => new Date());
  }

  async resolveScope(userId: string): Promise<ReminderScope> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { organizationId: true, orgMembershipStatus: true },
    });
    if (user?.organizationId && user.orgMembershipStatus === 'active') {
      return { type: 'organization', id: user.organizationId };
    }
    return { type: 'user', id: userId };
  }

  async list(
    userId: string,
    opts: { locale: Locale; from?: Date; to?: Date; now?: Date; includeWfirma?: boolean }
  ): Promise<RemindersList> {
    const now = opts.now ?? this.now();
    const todayStr = localStr(now);
    const from = opts.from ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 31);
    const to = opts.to ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 45);
    const fromStr = localStr(from);
    const toStr = localStr(to);

    const scope = await this.resolveScope(userId);
    const userScope: ReminderScope = { type: 'user', id: userId };
    const [scopeRows, optOuts, customs] = await Promise.all([
      this.prisma.reminderStatus.findMany({ where: { scopeType: scope.type, scopeId: scope.id } }),
      this.prisma.reminderRuleOptOut.findMany({ where: { scopeType: scope.type, scopeId: scope.id } }),
      this.prisma.customReminder.findMany({ where: { userId, deletedAt: null } }),
    ]);
    const userRows: StatusRow[] =
      scope.type === 'user'
        ? scopeRows
        : await this.prisma.reminderStatus.findMany({ where: { scopeType: userScope.type, scopeId: userScope.id } });

    const statusByKey = new Map<string, StatusRow>();
    for (const r of scopeRows as StatusRow[]) if (!r.itemKey.startsWith('custom:')) statusByKey.set(r.itemKey, r);
    for (const r of userRows) if (r.itemKey.startsWith('custom:')) statusByKey.set(r.itemKey, r);

    const optedOut = new Set<string>((optOuts as { ruleGroup: string }[]).map((o) => o.ruleGroup));
    const items: ReminderItem[] = [];

    const build = (base: Omit<ReminderItem, 'daysUntil' | 'urgency' | 'status'>): ReminderItem => {
      const daysUntil = daysBetween(todayStr, base.date);
      const row = statusByKey.get(base.key);
      const status = (row?.status ?? 'open') as ReminderItemStatus;
      const item: ReminderItem = { ...base, daysUntil, urgency: urgencyOf(daysUntil), status };
      if (row && status !== 'open') {
        item.statusSource = row.source as 'manual' | 'ai_budget';
        if (row.evidence) item.evidence = row.evidence as PaymentEvidence;
      }
      return item;
    };

    // Tax deadlines for every month touching [from, to]
    const seen = new Set<string>();
    // Start one month early: a deadline shifted past a weekend/holiday lands in the
    // month after its rule month. The date filter below drops the extras.
    let startY = from.getFullYear();
    let startM = from.getMonth();
    if (startM < 1) {
      startM = 12;
      startY -= 1;
    }
    for (let y = startY, m = startM; y * 12 + m <= to.getFullYear() * 12 + to.getMonth() + 1; ) {
      for (const d of this.deps.taxCalendar.getDeadlines({ year: y, month: m }, opts.locale)) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const date = localStr(d.date);
        if (date < fromStr || date > toStr) continue;
        const ruleGroup = ruleGroupOf(d.ruleKey);
        if (optedOut.has(ruleGroup)) continue;
        items.push(
          build({ key: d.id, kind: 'tax', ruleGroup, title: d.name, description: d.description, date, canOptOut: true })
        );
      }
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }

    // Custom reminders (occurrences inside the window)
    for (const c of customs as any[]) {
      for (const occ of expandOccurrences(c, utcOf(fromStr), utcOf(toStr))) {
        const date = utcStr(occ);
        items.push(
          build({
            key: `custom:${c.id}:${date}`,
            kind: 'custom',
            title: c.title,
            description: c.note ?? undefined,
            date,
            canOptOut: false,
            customId: c.id,
            customDate: utcStr(new Date(c.date)),
            repeat: c.repeat,
          })
        );
      }
    }

    // wFirma terms + not-vat-payer hint; failures degrade silently
    let showVatHint = false;
    if (opts.includeWfirma !== false) {
      const wf = await this.loadWfirmaData(userId, fromStr, toStr, now);
      for (const t of wf.terms) {
        const date = utcStr(new Date(t.date));
        if (date < fromStr || date > toStr) continue;
        items.push(
          build({ key: `wfirma-term:${t.id}:${date}`, kind: 'wfirma_term', title: t.description || 'wFirma', date, canOptOut: false })
        );
      }
      showVatHint = wf.vatPayer === false;
    }

    const hints: RemindersList['hints'] = [];
    if (showVatHint && !optedOut.has('vat-7')) {
      const dismissed = await this.prisma.reminderHint.findUnique({
        where: { scopeType_scopeId_hintKey: { scopeType: scope.type, scopeId: scope.id, hintKey: 'not-vat-payer' } },
      });
      if (!dismissed) hints.push({ key: 'not-vat-payer' });
    }

    const isClosed = (i: ReminderItem) => i.status === 'done' || i.status === 'paid';
    items.sort((a, b) => Number(isClosed(a)) - Number(isClosed(b)) || a.date.localeCompare(b.date));

    return {
      items,
      hidden: [...optedOut].sort().map((g) => ({ ruleGroup: g, label: g.toUpperCase() })),
      hints,
    };
  }

  async setStatus(userId: string, key: string, status: 'done' | 'open'): Promise<void> {
    const scope = await this.scopeForKey(userId, key);
    const where = this.statusWhere(scope, key);
    if (status === 'done') {
      await this.prisma.reminderStatus.upsert({
        where,
        create: { scopeType: scope.type, scopeId: scope.id, itemKey: key, status: 'done', source: 'manual', setByUserId: userId },
        update: { status: 'done', source: 'manual', evidence: Prisma.DbNull, setByUserId: userId },
      });
      return;
    }
    const row = await this.prisma.reminderStatus.findUnique({ where });
    if (!row) return;
    const dismissed: string[] = row.dismissedExpenseIds ?? [];
    if (row.source === 'manual' && dismissed.length === 0) {
      await this.prisma.reminderStatus.delete({ where });
      return;
    }
    await this.reopen(where, row, userId);
  }

  async confirmSuggestion(userId: string, key: string): Promise<void> {
    const scope = await this.scopeForKey(userId, key);
    const where = this.statusWhere(scope, key);
    await this.requireSuggested(where);
    await this.prisma.reminderStatus.update({ where, data: { status: 'paid', setByUserId: userId } });
  }

  async rejectSuggestion(userId: string, key: string): Promise<void> {
    const scope = await this.scopeForKey(userId, key);
    const where = this.statusWhere(scope, key);
    const row = await this.requireSuggested(where);
    await this.reopen(where, row, userId);
  }

  async setOptOut(userId: string, ruleGroup: string, optedOut: boolean): Promise<void> {
    if (!RULE_GROUPS.includes(ruleGroup)) throw new ReminderValidationError(`Unknown rule group: ${ruleGroup}`);
    const scope = await this.resolveScope(userId);
    const where = { scopeType_scopeId_ruleGroup: { scopeType: scope.type, scopeId: scope.id, ruleGroup } };
    if (optedOut) {
      await this.prisma.reminderRuleOptOut.upsert({
        where,
        create: { scopeType: scope.type, scopeId: scope.id, ruleGroup, setByUserId: userId },
        update: {},
      });
    } else {
      await this.prisma.reminderRuleOptOut.deleteMany({ where: { scopeType: scope.type, scopeId: scope.id, ruleGroup } });
    }
  }

  async dismissHint(userId: string, hintKey: string): Promise<void> {
    if (!HINT_KEYS.includes(hintKey)) throw new ReminderValidationError(`Unknown hint: ${hintKey}`);
    const scope = await this.resolveScope(userId);
    await this.prisma.reminderHint.upsert({
      where: { scopeType_scopeId_hintKey: { scopeType: scope.type, scopeId: scope.id, hintKey } },
      create: { scopeType: scope.type, scopeId: scope.id, hintKey },
      update: {},
    });
  }

  async createCustom(userId: string, input: CustomReminderInput) {
    const data = this.validateCustom(input, true);
    return this.prisma.customReminder.create({ data: { userId, ...data } });
  }

  async updateCustom(userId: string, id: string, patch: Partial<CustomReminderInput>) {
    await this.requireOwnCustom(userId, id);
    const data = this.validateCustom(patch, false);
    return this.prisma.customReminder.update({ where: { id }, data });
  }

  async deleteCustom(userId: string, id: string): Promise<void> {
    await this.requireOwnCustom(userId, id);
    await this.prisma.customReminder.update({ where: { id }, data: { deletedAt: this.now() } });
  }

  /** `targetDate` is read with local date components: pass a local-midnight Date. */
  async dueForNotification(userId: string, targetDate: Date, locale: Locale): Promise<ReminderItem[]> {
    const target = localStr(targetDate);
    const res = await this.list(userId, { locale, from: targetDate, to: targetDate, includeWfirma: false });
    return res.items.filter(
      (i) =>
        (i.status === 'open' || i.status === 'suggested') &&
        i.date === target &&
        (i.kind === 'tax' || i.kind === 'custom')
    );
  }

  // ---- helpers -----------------------------------------------------------

  /**
   * Terms + vatPayer for the window, cached ~10 min per user. Never throws: on a wFirma
   * failure returns what was fetched so far (not cached), so the next call retries.
   */
  private async loadWfirmaData(userId: string, fromStr: string, toStr: string, now: Date): Promise<WfirmaData> {
    const key = `${userId}:${fromStr}:${toStr}`;
    const nowMs = now.getTime();
    const hit = this.wfirmaCache.get(key);
    if (hit && hit.expiresAt > nowMs) return hit.value;

    const value: WfirmaData = { terms: [] };
    try {
      if (!(await this.deps.wfirmaFactory.hasUserCredentials(userId))) return value;
      const wfirma = await this.deps.wfirmaFactory.getServiceForUser(userId);
      value.terms = (await wfirma.findTerms({ dateFrom: utcOf(fromStr), dateTo: utcOf(toStr), limit: 100 })) ?? [];
      const company = await wfirma.getCompanyData();
      value.vatPayer = company?.vatPayer;
    } catch (error) {
      logger.warn('Reminders: wFirma data unavailable', { userId, error: (error as Error).message });
      return { terms: value.terms };
    }

    if (this.wfirmaCache.size >= WFIRMA_CACHE_MAX) {
      for (const [k, v] of this.wfirmaCache) if (v.expiresAt <= nowMs) this.wfirmaCache.delete(k);
      if (this.wfirmaCache.size >= WFIRMA_CACHE_MAX) this.wfirmaCache.clear();
    }
    this.wfirmaCache.set(key, { expiresAt: nowMs + WFIRMA_CACHE_TTL_MS, value });
    return value;
  }

  private statusWhere(scope: ReminderScope, key: string) {
    return { scopeType_scopeId_itemKey: { scopeType: scope.type, scopeId: scope.id, itemKey: key } };
  }

  private async reopen(where: any, row: any, userId: string): Promise<void> {
    const dismissed: string[] = [...(row.dismissedExpenseIds ?? [])];
    const evId = (row.evidence as PaymentEvidence | null)?.externalId;
    if (evId && !dismissed.includes(evId)) dismissed.push(evId);
    await this.prisma.reminderStatus.update({
      where,
      data: { status: 'open', evidence: Prisma.DbNull, dismissedExpenseIds: dismissed, setByUserId: userId },
    });
  }

  private async requireSuggested(where: any) {
    const row = await this.prisma.reminderStatus.findUnique({ where });
    if (!row || row.status !== 'suggested') throw new ReminderValidationError('Item has no pending suggestion');
    return row;
  }

  /** Validates the key and returns the scope its status lives in. */
  private async scopeForKey(userId: string, key: string): Promise<ReminderScope> {
    const custom = CUSTOM_KEY.exec(key);
    if (custom) {
      const date = parseIsoDate(custom[2]);
      if (!date) throw new ReminderValidationError('Invalid reminder key');
      const row = await this.requireOwnCustom(userId, custom[1]);
      if (expandOccurrences(row, date, date).length === 0) throw new ReminderValidationError('Invalid reminder date');
      return { type: 'user', id: userId };
    }
    const term = TERM_KEY.exec(key);
    if (term) {
      if (!parseIsoDate(term[2])) throw new ReminderValidationError('Invalid reminder key');
      return this.resolveScope(userId);
    }
    const tax = TAX_KEY.exec(key);
    if (tax) {
      const exists = this.deps.taxCalendar
        .getDeadlines({ year: parseInt(tax[2], 10), month: parseInt(tax[3], 10) }, 'en')
        .some((d) => d.id === key);
      if (exists) return this.resolveScope(userId);
    }
    throw new ReminderValidationError('Invalid reminder key');
  }

  private async requireOwnCustom(userId: string, id: string) {
    const row = await this.prisma.customReminder.findFirst({ where: { id, userId, deletedAt: null } });
    if (!row) throw new ReminderNotFoundError();
    return row;
  }

  private validateCustom(input: Partial<CustomReminderInput>, full: boolean) {
    const data: { title?: string; note?: string | null; date?: Date; repeat?: 'none' | 'monthly' } = {};
    if (full || input.title !== undefined) {
      const title = (input.title ?? '').trim();
      if (title.length < 1 || title.length > 120) throw new ReminderValidationError('Title must be 1-120 characters');
      data.title = title;
    }
    if (input.note !== undefined) {
      if (input.note.length > 500) throw new ReminderValidationError('Note must be at most 500 characters');
      data.note = input.note.trim() || null;
    }
    if (full || input.date !== undefined) {
      const date = parseIsoDate(input.date ?? '');
      if (!date) throw new ReminderValidationError('Date must be YYYY-MM-DD');
      data.date = date;
    }
    if (input.repeat !== undefined || full) {
      const repeat = input.repeat ?? 'none';
      if (repeat !== 'none' && repeat !== 'monthly') throw new ReminderValidationError('Invalid repeat');
      data.repeat = repeat;
    }
    return data;
  }
}
