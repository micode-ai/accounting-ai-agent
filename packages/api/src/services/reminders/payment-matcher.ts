/**
 * Pure matcher: pairs tax deadlines with bank-mirror expenses.
 * No I/O, no clock access.
 */
import type { TaxPeriod } from '../../types/tax-calendar.types';
import { ruleGroupOf } from '../tax-calendar.service';

export interface MatchableDeadline {
  key: string;
  ruleKey: string;
  date: Date;
  period: TaxPeriod;
}

export interface MatchableExpense {
  accountId: string;
  externalId: string;
  amount: string;
  currency: string;
  date: Date;
  text: string;
}

export interface MatchOptions {
  /**
   * Deadlines already closed (done/paid). They compete for expenses like open ones,
   * so a payment nearest a closed deadline is never handed to another one, but they
   * produce no matches. They are never "used up": each absorbs every expense it wins.
   */
  closed?: MatchableDeadline[];
  /** `accountId:externalId` of expenses already serving as evidence elsewhere */
  usedExpenses?: Iterable<string>;
}

export interface PaymentMatch {
  key: string;
  status: 'paid' | 'suggested';
  expense: MatchableExpense;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_BEFORE_DAYS = 35;
const WINDOW_AFTER_DAYS = 30;

/** Form symbols per group; pit-11 and zus are intentionally absent */
const GROUP_SYMBOLS: Record<string, RegExp> = {
  'vat-7': /\b(VAT-?7K?|JPK[_ ]?V7[MK]?|V7[MK])\b/i,
  'vat-ue': /\bVAT-?UE\b/i,
  'pit-4': /\bPIT-?4R?\b/i,
  'pit-8ar': /\bPIT-?8AR\b/i,
  'cit': /\bCIT(-?8)?\b/i,
};

/** Monthly CIT advance: "CIT-8"/"CIT8" text is the annual return and never counts here */
const MONTHLY_CIT_RE = /\bCIT\b(?!-?8)/i;

function symbolFor(deadline: MatchableDeadline, group: string): RegExp | undefined {
  if (group === 'cit' && deadline.ruleKey !== 'cit-8') return MONTHLY_CIT_RE;
  return GROUP_SYMBOLS[group];
}

const ZUS_RE = /\bZUS\b|Zak[łl]ad Ubezpiecze[ńn] Spo[łl]ecznych|\bDRA\b/i;
const TAX_OFFICE_RE = /Urz[ąa]d Skarbowy|mikrorachunek/i;
/** Bare "US" is case-sensitive and only counts with a micro-account title marker */
const US_RE = /\bUS\b/;
const MICRO_MARKER_RE = /\/(TI|SFP)\//;
const OKR_ANY_RE = /\/OKR\//i;
const OKR_RE = /\/OKR\/(\d{2})(?:M(\d{2})|R)/i;

export function parseOkrPeriod(text: string): TaxPeriod | null {
  const m = OKR_RE.exec(text);
  if (!m) return null;
  const year = 2000 + parseInt(m[1], 10);
  if (m[2] !== undefined) {
    return { kind: 'month', year, month: parseInt(m[2], 10) };
  }
  return { kind: 'year', year };
}

function samePeriod(a: TaxPeriod, b: TaxPeriod): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'year') return a.year === b.year;
  return b.kind === 'month' && a.year === b.year && a.month === b.month;
}

function inWindow(expense: MatchableExpense, deadline: MatchableDeadline): boolean {
  const t = expense.date.getTime();
  const c = deadline.date.getTime();
  return t >= c - WINDOW_BEFORE_DAYS * DAY_MS && t <= c + WINDOW_AFTER_DAYS * DAY_MS;
}

function hasAnySymbol(text: string): boolean {
  return Object.values(GROUP_SYMBOLS).some((re) => re.test(text));
}

/** Declarations that carry no payment: never matched */
function isDeclarationOnly(d: MatchableDeadline): boolean {
  const group = ruleGroupOf(d.ruleKey);
  if (group === 'vat-ue' || group === 'pit-11') return true;
  return d.period.kind === 'year' && (group === 'pit-4' || group === 'pit-8ar');
}

interface Candidate {
  strength: 1 | 2 | 3;
  distance: number;
  deadline: MatchableDeadline;
  expense: MatchableExpense;
}

export function matchTaxPayments(
  deadlines: MatchableDeadline[],
  expenses: MatchableExpense[],
  blocked: Map<string, Set<string>>,
  opts: MatchOptions = {},
): PaymentMatch[] {
  const closedKeys = new Set((opts.closed ?? []).map((c) => c.key));
  const allDeadlines = [...deadlines.filter((dd) => !closedKeys.has(dd.key)), ...(opts.closed ?? [])];
  const candidates: Candidate[] = [];
  const dist = (e: MatchableExpense, dd: MatchableDeadline) => Math.abs(e.date.getTime() - dd.date.getTime());
  const isBlocked = (dd: MatchableDeadline, e: MatchableExpense) => blocked.get(dd.key)?.has(e.externalId) ?? false;

  for (const expense of expenses) {
    const okr = parseOkrPeriod(expense.text);
    const okrUnparsed = !okr && OKR_ANY_RE.test(expense.text);
    const symbolPresent = hasAnySymbol(expense.text);
    const taxOfficeText =
      TAX_OFFICE_RE.test(expense.text) || (US_RE.test(expense.text) && MICRO_MARKER_RE.test(expense.text));
    let nearest: Candidate | null = null;

    for (const deadline of allDeadlines) {
      if (isDeclarationOnly(deadline) || !inWindow(expense, deadline) || isBlocked(deadline, expense)) continue;
      const group = ruleGroupOf(deadline.ruleKey);
      const distance = dist(expense, deadline);

      const symbol = symbolFor(deadline, group);
      if (symbol && symbol.test(expense.text)) {
        if (okrUnparsed) {
          candidates.push({ strength: 3, distance, deadline, expense });
        } else if (!okr || samePeriod(okr, deadline.period)) {
          candidates.push({ strength: 1, distance, deadline, expense });
        }
        continue;
      }
      if (group === 'zus' && ZUS_RE.test(expense.text)) {
        candidates.push({ strength: 2, distance, deadline, expense });
        continue;
      }
      if (group !== 'zus' && group !== 'pit-11' && !symbolPresent && taxOfficeText && (!okr || samePeriod(okr, deadline.period))) {
        const cand: Candidate = { strength: 3, distance, deadline, expense };
        if (
          !nearest ||
          distance < nearest.distance ||
          (distance === nearest.distance &&
            (deadline.date.getTime() < nearest.deadline.date.getTime() ||
              (deadline.date.getTime() === nearest.deadline.date.getTime() && deadline.key < nearest.deadline.key)))
        ) {
          nearest = cand;
        }
      }
    }
    if (nearest) candidates.push(nearest);
  }

  candidates.sort(
    (a, b) =>
      a.strength - b.strength ||
      a.distance - b.distance ||
      (a.deadline.key < b.deadline.key ? -1 : a.deadline.key > b.deadline.key ? 1 : 0) ||
      (a.expense.externalId < b.expense.externalId ? -1 : a.expense.externalId > b.expense.externalId ? 1 : 0),
  );

  const usedDeadlines = new Set<string>();
  const usedExpenses = new Set<string>(opts.usedExpenses ?? []);
  const result: PaymentMatch[] = [];
  for (const c of candidates) {
    const expKey = `${c.expense.accountId}:${c.expense.externalId}`;
    if (usedExpenses.has(expKey)) continue;
    if (closedKeys.has(c.deadline.key)) {
      usedExpenses.add(expKey);
      continue;
    }
    if (usedDeadlines.has(c.deadline.key)) continue;
    usedDeadlines.add(c.deadline.key);
    usedExpenses.add(expKey);
    result.push({ key: c.deadline.key, status: c.strength === 3 ? 'suggested' : 'paid', expense: c.expense });
  }
  return result;
}
