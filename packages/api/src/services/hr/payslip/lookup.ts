/**
 * Which payslip(s) a chat request means: the caller's own card(s), a named card the caller can write, or a whole
 * month (admin / JDG owner). Returns record ids and periods only, never amounts: the PDF is rendered later by
 * the regular payslip routes, which check access again.
 */

import type { PrismaClient } from '@prisma/client';
import type { HrAccess } from '../hr-access';
import { isChecksAdmin } from '../checks/hr-checks.service';
import { warsawToday } from '../../ai-budget/ai-budget.domain';

export type PayslipAttachment = { kind: 'record'; recordId: string; period: string } | { kind: 'month'; period: string };

export interface PayslipQuery {
  employee?: string;
  period?: string;
  wholeMonth?: boolean;
}

export type PayslipLookup =
  | { status: 'ok'; employeeName: string | null; period: string; attachments: PayslipAttachment[] }
  | { status: 'no_linked_card'; canAskOthers: boolean }
  | { status: 'not_found' }
  | { status: 'ambiguous'; candidates: { name: string; former: boolean }[] }
  | { status: 'no_record'; period: string; latestPeriod: string | null }
  | { status: 'admin_only' }
  | { status: 'empty_month'; period: string };

type Card = {
  id: string;
  firstName: string;
  lastName: string;
  userId: string | null;
  organizationId: string | null;
  linkedUserId: string | null;
  deletedAt: Date | null;
};

const COMBINING_MARKS = /[̀-ͯ]/g;

/** Lowercase, no diacritics (ł has no decomposition, so it is mapped by hand), single spaces. */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .replace(/[łŁ]/g, 'l')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const fullName = (c: Card) => `${c.firstName} ${c.lastName}`.trim();
const tokensOf = (c: Card) => normalizeName(fullName(c)).split(/[\s-]+/).filter(Boolean);

/**
 * Whole name parts only: every query word must be a first/last name part ("anna" is not "Joanna"). When no card
 * matches that way, cards whose name parts merely start with the words are returned as `partial`: the caller asks
 * back instead of attaching ("Nowak" vs "Nowakowska"). One exact full name (either order) wins over other hits.
 */
function matchCards(cards: Card[], query: string): { hits: Card[]; partial: boolean } {
  const q = normalizeName(query);
  const words = q.split(/[\s-]+/).filter(Boolean);
  if (words.length === 0) return { hits: [], partial: false };
  const whole = cards.filter(c => words.every(w => tokensOf(c).includes(w)));
  if (whole.length > 1) {
    const exact = whole.filter(c => {
      const first = normalizeName(c.firstName);
      const last = normalizeName(c.lastName);
      return q === `${first} ${last}` || q === `${last} ${first}`;
    });
    return { hits: exact.length === 1 ? exact : whole, partial: false };
  }
  if (whole.length === 1) return { hits: whole, partial: false };
  const prefix = cards.filter(c => words.every(w => tokensOf(c).some(t => t.startsWith(w))));
  return { hits: prefix, partial: true };
}

const currentMonth = (now: Date) => warsawToday(now).slice(0, 7);
const candidatesOf = (cards: Card[]) => cards.map(c => ({ name: fullName(c), former: c.deletedAt !== null }));

export async function findPayslips(
  prisma: PrismaClient,
  access: HrAccess,
  query: PayslipQuery,
  clock: () => Date = () => new Date(),
): Promise<PayslipLookup> {
  const named = query.employee?.trim();

  // A name wins over wholeMonth: the user asked about one person.
  if (query.wholeMonth && !named) {
    if (!isChecksAdmin(access)) return { status: 'admin_only' };
    const latest = await prisma.payrollRecord.findFirst({
      where: { employee: access.historyWhere, ...(query.period ? { period: query.period } : {}) },
      select: { period: true },
      orderBy: { period: 'desc' },
    });
    if (!latest) return { status: 'empty_month', period: query.period ?? currentMonth(clock()) };
    return { status: 'ok', employeeName: null, period: latest.period, attachments: [{ kind: 'month', period: latest.period }] };
  }

  const cards = (await prisma.employee.findMany({
    where: access.visibleHistoryWhere,
    select: { id: true, firstName: true, lastName: true, userId: true, organizationId: true, linkedUserId: true, deletedAt: true },
  })) as Card[];
  const isOwn = (c: Card) => c.linkedUserId === access.userId;

  let cardIds: string[];
  let employeeName: string | null = null;
  if (named) {
    // Cards the caller manages, plus their own linked card(s): a member may name themselves.
    const { hits, partial } = matchCards(cards.filter(c => access.canWrite(c) || isOwn(c)), named);
    if (hits.length === 0) return { status: 'not_found' };
    if (partial || hits.length > 1) return { status: 'ambiguous', candidates: candidatesOf(hits) };
    const card = hits[0];
    cardIds = [card.id];
    employeeName = isOwn(card) ? null : fullName(card);
  } else {
    // Every card linked to the caller, former ones included (a card recreated by an import or a re-hire).
    const own = cards.filter(isOwn);
    if (own.length === 0) return { status: 'no_linked_card', canAskOthers: isChecksAdmin(access) };
    cardIds = own.map(c => c.id);
  }

  const records = await prisma.payrollRecord.findMany({
    where: { employeeId: cardIds.length === 1 ? cardIds[0] : { in: cardIds } },
    select: { id: true, period: true, createdAt: true },
    orderBy: [{ period: 'desc' }, { createdAt: 'asc' }],
  });
  const latestPeriod = records[0]?.period ?? null;
  const period = query.period ?? latestPeriod;
  const inPeriod = period ? records.filter(r => r.period === period) : [];
  if (!period || inPeriod.length === 0) {
    return { status: 'no_record', period: period ?? currentMonth(clock()), latestPeriod };
  }
  return {
    status: 'ok',
    employeeName,
    period,
    attachments: inPeriod.map(r => ({ kind: 'record' as const, recordId: r.id, period: r.period })),
  };
}
