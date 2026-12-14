/**
 * Which payslip(s) a chat request means: the caller's own card, a named card the caller can write, or a whole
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

/** Lowercase, no diacritics (ł is not a combining mark), single spaces. */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'l')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const fullName = (c: Card) => `${c.firstName} ${c.lastName}`.trim();

/** Every query word is part of the name; one exact full name (either order) wins over partial matches. */
function matchCards(cards: Card[], query: string): Card[] {
  const q = normalizeName(query);
  const words = q.split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const hits = cards.filter(c => {
    const name = normalizeName(fullName(c));
    return words.every(w => name.includes(w));
  });
  if (hits.length <= 1) return hits;
  const exact = hits.filter(c => {
    const first = normalizeName(c.firstName);
    const last = normalizeName(c.lastName);
    return q === `${first} ${last}` || q === `${last} ${first}`;
  });
  return exact.length === 1 ? exact : hits;
}

const currentMonth = (now: Date) => warsawToday(now).slice(0, 7);

export async function findPayslips(
  prisma: PrismaClient,
  access: HrAccess,
  query: PayslipQuery,
  clock: () => Date = () => new Date(),
): Promise<PayslipLookup> {
  if (query.wholeMonth) {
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

  let card: Card;
  let employeeName: string | null = null;
  if (query.employee?.trim()) {
    const matches = matchCards(cards.filter(c => access.canWrite(c)), query.employee);
    if (matches.length === 0) return { status: 'not_found' };
    if (matches.length > 1) {
      return { status: 'ambiguous', candidates: matches.map(c => ({ name: fullName(c), former: c.deletedAt !== null })) };
    }
    card = matches[0];
    employeeName = fullName(card);
  } else {
    const own = cards.filter(c => c.linkedUserId === access.userId);
    const live = own.find(c => c.deletedAt === null);
    if (!live && own.length === 0) return { status: 'no_linked_card', canAskOthers: isChecksAdmin(access) };
    card = live ?? own[0];
  }

  const records = await prisma.payrollRecord.findMany({
    where: { employeeId: card.id },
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
