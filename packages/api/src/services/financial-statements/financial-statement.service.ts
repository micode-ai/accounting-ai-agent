import type { PrismaClient } from '@prisma/client';
import { resolveDataScope, type DataScope } from '../scope';
import { logger } from '../../utils/logger';
import { parseStatement, normalizeNip } from './statement-parser';
import { parseInterimRzis } from './interim-rzis-parser';
import { warsawToday } from '../ai-budget/ai-budget.domain';
import { StatementParseError, type KeyMetrics, type ParsedStatement, type StatementVariant } from './statement.types';

export type StatementWarningCode =
  | 'balance_mismatch'
  | 'net_result_not_found'
  | 'nip_mismatch'
  | 'prior_year_mismatch'
  | 'result_mismatch';

export type StatementKind = 'annual' | 'interim';

export interface StatementWarning {
  code: StatementWarningCode;
  details?: Record<string, number | string>;
}

export interface StatementSummary {
  id: string;
  kind: StatementKind;
  periodFrom: string;
  periodTo: string;
  fiscalYear: number;
  variant: StatementVariant;
  companyName: string | null;
  nip: string | null;
  metrics: KeyMetrics;
  warnings: StatementWarning[];
  replaced: boolean;
}

export class StatementAccessError extends Error {
  constructor(public readonly code: 'not_allowed' | 'not_found') {
    super(code);
    this.name = 'StatementAccessError';
  }
}

export interface FinancialStatementDeps {
  prisma: PrismaClient;
  getCompanyNip: (userId: string) => Promise<string | null>;
  /** Clock for the "period ends in the future" check; defaults to the system clock. */
  now?: () => Date;
}

/** Every column except the (large) rawXml / rawFile, which must never be loaded by read paths. */
const STATEMENT_SELECT = {
  id: true,
  kind: true,
  scopeType: true,
  scopeId: true,
  fiscalYear: true,
  periodFrom: true,
  periodTo: true,
  variant: true,
  rzisForm: true,
  unitMultiplier: true,
  schemaVersion: true,
  companyName: true,
  nip: true,
  nipKey: true,
  krs: true,
  revenue: true,
  operatingResult: true,
  grossResult: true,
  netResult: true,
  totalAssets: true,
  equity: true,
  parsed: true,
  fileName: true,
  uploadedById: true,
  createdAt: true,
  updatedAt: true,
} as const;

const COMPARED_FIELDS = ['revenue', 'netResult', 'totalAssets', 'equity'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

const toDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const shiftDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const differs = (a: number, b: number) => Math.abs(a - b) >= 0.01;

function rowMetrics(row: any): KeyMetrics {
  return {
    revenue: num(row.revenue),
    operatingResult: num(row.operatingResult),
    grossResult: num(row.grossResult),
    netResult: num(row.netResult),
    totalAssets: num(row.totalAssets),
    equity: num(row.equity),
  };
}

/** `earlier` = figures of the earlier year itself; `reported` = same year as the later statement reports it. */
function comparePriorYear(earlier: KeyMetrics, reported: KeyMetrics): StatementWarning[] {
  const out: StatementWarning[] = [];
  for (const field of COMPARED_FIELDS) {
    const stored = earlier[field];
    const rep = reported[field];
    if (stored === null || stored === undefined || rep === null || rep === undefined) continue;
    if (differs(stored, rep)) out.push({ code: 'prior_year_mismatch', details: { field, stored, reported: rep } });
  }
  return out;
}

function toSummary(row: any, warnings: StatementWarning[], replaced = false): StatementSummary {
  return {
    id: row.id,
    kind: row.kind ?? 'annual',
    periodFrom: ymd(row.periodFrom),
    periodTo: ymd(row.periodTo),
    fiscalYear: row.fiscalYear,
    variant: row.variant,
    companyName: row.companyName ?? null,
    nip: row.nip ?? null,
    metrics: rowMetrics(row),
    warnings,
    replaced,
  };
}

const toWarnings = (codes: string[]): StatementWarning[] => codes.map(code => ({ code: code as StatementWarningCode }));

const storedWarnings = (row: any): StatementWarning[] => {
  const parsed = row.parsed as (ParsedStatement & { warningDetails?: StatementWarning[] }) | null;
  if (parsed?.warningDetails) return parsed.warningDetails;
  return toWarnings(parsed?.warnings ?? []);
};

const uniqueWhere = (key: object) => ({ scopeType_scopeId_nipKey_periodFrom_periodTo: key });

/** Columns shared by annual and interim rows (kind, NIP and raw content are set by the caller). */
function statementData(parsed: ParsedStatement, warnings: StatementWarning[], fiscalYear: number, fileName: string | null) {
  const { header, metrics } = parsed;
  return {
    fiscalYear,
    variant: header.variant,
    rzisForm: header.rzisForm,
    unitMultiplier: header.unitMultiplier,
    schemaVersion: header.schemaVersion,
    companyName: header.companyName,
    krs: header.krs,
    revenue: metrics.revenue,
    operatingResult: metrics.operatingResult,
    grossResult: metrics.grossResult,
    netResult: metrics.netResult,
    totalAssets: metrics.totalAssets,
    equity: metrics.equity,
    parsed: { ...parsed, warnings: warnings.map(w => w.code), warningDetails: warnings } as any,
    fileName,
  };
}

export class FinancialStatementService {
  private readonly prisma: PrismaClient;
  private readonly getCompanyNip: (userId: string) => Promise<string | null>;
  private readonly now: () => Date;

  constructor(deps: FinancialStatementDeps) {
    this.prisma = deps.prisma;
    this.getCompanyNip = deps.getCompanyNip;
    this.now = deps.now ?? (() => new Date());
  }

  async upload(userId: string, xml: string, fileName: string | null): Promise<StatementSummary> {
    const parsed = await parseStatement(xml);
    const scope = await resolveDataScope(this.prisma, userId);
    const { header } = parsed;
    const nipKey = normalizeNip(header.nip);
    const periodFrom = toDate(header.periodFrom);
    const periodTo = toDate(header.periodTo);
    const fiscalYear = periodTo.getUTCFullYear();

    const key = { scopeType: scope.type, scopeId: scope.id, nipKey, periodFrom, periodTo };
    const existing = await this.db.findUnique({ where: uniqueWhere(key), select: STATEMENT_SELECT });
    if (existing && !this.canModify(existing, userId, scope)) throw new StatementAccessError('not_allowed');

    const warnings = toWarnings(parsed.warnings);

    const companyNip = normalizeNip(await this.getCompanyNip(userId));
    if (companyNip && nipKey && companyNip !== nipKey) {
      warnings.push({ code: 'nip_mismatch', details: { statement: nipKey, company: companyNip } });
    }
    const prior = await this.priorYearWarnings(scope, nipKey, periodFrom, periodTo, parsed);
    warnings.push(...prior.own, ...prior.forNextRow);

    const data = {
      ...statementData(parsed, warnings, fiscalYear, fileName),
      kind: 'annual' as const,
      nip: header.nip,
      rawXml: xml,
      rawFile: null,
    };
    const { row, replaced } = await this.store(userId, scope, key, data, existing);

    if (prior.forNextRow.length > 0 && prior.next) {
      // The upload already succeeded; a failed bookkeeping update must not fail it.
      try {
        await this.appendWarnings(prior.next, prior.forNextRow);
      } catch (error) {
        logger.warn('Could not append prior-year warnings to the next statement', { userId, error });
      }
    }
    return toSummary(row, warnings, replaced);
  }

  /**
   * Stores a wFirma interim RZiS (XLSX). The file carries no NIP, so the company NIP from wFirma is
   * used ('' when unknown). A same-period interim row stored before the NIP was known is replaced and
   * takes over the NIP; with the NIP unknown, the only same-period row of the scope (any NIP) is
   * replaced and keeps its NIP. A period ending after today (Europe/Warsaw) is rejected
   * ('period_in_future'): wFirma would report figures that do not exist yet. No prior-year or
   * NIP-mismatch checks: interim periods are not years.
   */
  async uploadInterim(userId: string, file: Buffer, fileName: string | null): Promise<StatementSummary> {
    const parsed = await parseInterimRzis(file);
    if (parsed.header.periodTo > warsawToday(this.now())) {
      throw new StatementParseError('period_in_future', 'Interim period ends after today');
    }
    const scope = await resolveDataScope(this.prisma, userId);
    const periodFrom = toDate(parsed.header.periodFrom);
    const periodTo = toDate(parsed.header.periodTo);
    const fiscalYear = periodTo.getUTCFullYear();
    const companyNip = normalizeNip(await this.getCompanyNip(userId));

    const candidates: any[] = await this.db.findMany({
      where: {
        scopeType: scope.type,
        scopeId: scope.id,
        kind: 'interim',
        periodFrom,
        periodTo,
        ...(companyNip ? { nipKey: { in: [companyNip, ''] } } : {}),
      },
      select: STATEMENT_SELECT,
    });
    const existing = companyNip
      ? (candidates.find(c => c.nipKey === companyNip) ?? candidates[0] ?? null)
      : candidates.length === 1
        ? candidates[0]
        : (candidates.find(c => c.nipKey === '') ?? null);
    if (existing && !this.canModify(existing, userId, scope)) throw new StatementAccessError('not_allowed');

    // With the company NIP unknown, a replaced row keeps the NIP it already has.
    const nipKey: string = companyNip || existing?.nipKey || '';
    const warnings = toWarnings(parsed.warnings);
    const key = { scopeType: scope.type, scopeId: scope.id, nipKey, periodFrom, periodTo };
    const data = {
      ...statementData(parsed, warnings, fiscalYear, fileName),
      kind: 'interim' as const,
      // Written on replace too, so a row stored with nipKey '' takes over the now known NIP.
      nip: companyNip || existing?.nip || null,
      nipKey,
      rawXml: null,
      rawFile: file,
    };
    const { row, replaced } = await this.store(userId, scope, key, data, existing, 'interim');
    return toSummary(row, warnings, replaced);
  }

  /** Newest year-to-date interim statement (periodFrom = 1 January of `year`) of the scope. */
  async getLatestInterim(
    userId: string,
    year: number,
    nip?: string
  ): Promise<(StatementSummary & { parsed: ParsedStatement }) | null> {
    const scope = await resolveDataScope(this.prisma, userId);
    const rows = await this.db.findMany({
      where: {
        scopeType: scope.type,
        scopeId: scope.id,
        kind: 'interim',
        fiscalYear: year,
        periodFrom: toDate(`${year}-01-01`),
        ...(nip ? { nipKey: normalizeNip(nip) } : {}),
      },
      orderBy: [{ periodTo: 'desc' }, { updatedAt: 'desc' }],
      take: 1,
      select: STATEMENT_SELECT,
    });
    const row = rows[0];
    return row ? { ...toSummary(row, storedWarnings(row)), parsed: row.parsed as ParsedStatement } : null;
  }

  private get db(): any {
    return (this.prisma as any).financialStatement;
  }

  /**
   * Creates the row, or replaces `existing` (the caller already checked its permission). Replace keeps
   * the original uploader; the write itself re-checks ownership atomically. A concurrent create (P2002)
   * falls back to replacing the winner under the same permission rule; with `onlyKind`, a winner of
   * another kind (sharing the unique key) is never overwritten.
   */
  private async store(
    userId: string,
    scope: DataScope,
    key: { scopeType: string; scopeId: string; nipKey: string; periodFrom: Date; periodTo: Date },
    data: Record<string, unknown>,
    existing: any | null,
    onlyKind?: StatementKind
  ): Promise<{ row: any; replaced: boolean }> {
    const replace = async (current: any) => {
      const res = await this.db.updateMany({
        where: { id: current.id, ...(scope.isOrgAdmin ? {} : { uploadedById: userId }) },
        data,
      });
      if (res.count === 0) throw new StatementAccessError('not_allowed');
      return { ...current, ...data };
    };

    if (existing) return { row: await replace(existing), replaced: true };
    try {
      return { row: await this.db.create({ data: { ...key, ...data, uploadedById: userId } }), replaced: false };
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      // A concurrent upload created the row first: apply the same permission rule to it.
      const winner = await this.db.findUnique({ where: uniqueWhere(key), select: STATEMENT_SELECT });
      if (!winner || !this.canModify(winner, userId, scope)) throw new StatementAccessError('not_allowed');
      if (onlyKind && (winner.kind ?? 'annual') !== onlyKind) throw new StatementAccessError('not_allowed');
      return { row: await replace(winner), replaced: true };
    }
  }

  private canModify(row: any, userId: string, scope: DataScope): boolean {
    return row.uploadedById === userId || scope.isOrgAdmin;
  }

  /** Adds warnings to an already stored row's parsed blob, deduped by code + field. */
  private async appendWarnings(row: any, add: StatementWarning[]): Promise<void> {
    const parsed = (row.parsed ?? {}) as any;
    const details: StatementWarning[] = [...(parsed.warningDetails ?? storedWarnings(row))];
    const sig = (w: StatementWarning) => `${w.code}:${w.details?.field ?? ''}`;
    const seen = new Set(details.map(sig));
    for (const w of add) {
      if (!seen.has(sig(w))) {
        details.push(w);
        seen.add(sig(w));
      }
    }
    if (details.length === (parsed.warningDetails ?? storedWarnings(row)).length) return;
    await (this.prisma as any).financialStatement.update({
      where: { id: row.id },
      data: { parsed: { ...parsed, warnings: details.map(w => w.code), warningDetails: details } },
    });
  }

  async list(userId: string): Promise<StatementSummary[]> {
    const scope = await resolveDataScope(this.prisma, userId);
    const rows = await (this.prisma as any).financialStatement.findMany({
      where: { scopeType: scope.type, scopeId: scope.id },
      orderBy: { periodTo: 'desc' },
      select: STATEMENT_SELECT,
    });
    return rows.map((r: any) => toSummary(r, storedWarnings(r)));
  }

  async getByYear(
    userId: string,
    year: number,
    nip?: string
  ): Promise<Array<StatementSummary & { parsed: ParsedStatement }>> {
    const scope = await resolveDataScope(this.prisma, userId);
    const rows = await (this.prisma as any).financialStatement.findMany({
      where: {
        scopeType: scope.type,
        scopeId: scope.id,
        fiscalYear: year,
        kind: 'annual',
        ...(nip ? { nipKey: normalizeNip(nip) } : {}),
      },
      orderBy: { periodTo: 'desc' },
      select: STATEMENT_SELECT,
    });
    return rows.map((r: any) => ({ ...toSummary(r, storedWarnings(r)), parsed: r.parsed as ParsedStatement }));
  }

  async getById(userId: string, id: string): Promise<StatementSummary & { parsed: ParsedStatement }> {
    const scope = await resolveDataScope(this.prisma, userId);
    const row = await (this.prisma as any).financialStatement.findUnique({ where: { id }, select: STATEMENT_SELECT });
    if (!row || row.scopeType !== scope.type || row.scopeId !== scope.id) {
      throw new StatementAccessError('not_found');
    }
    return { ...toSummary(row, storedWarnings(row)), parsed: row.parsed as ParsedStatement };
  }

  async compare(userId: string, years: number[], nip?: string): Promise<StatementSummary[]> {
    const scope = await resolveDataScope(this.prisma, userId);
    const rows = await (this.prisma as any).financialStatement.findMany({
      where: {
        scopeType: scope.type,
        scopeId: scope.id,
        fiscalYear: { in: years },
        kind: 'annual',
        ...(nip ? { nipKey: normalizeNip(nip) } : {}),
      },
      orderBy: { periodTo: 'asc' },
      select: STATEMENT_SELECT,
    });
    return rows.map((r: any) => toSummary(r, storedWarnings(r)));
  }

  async delete(userId: string, id: string): Promise<void> {
    const scope = await resolveDataScope(this.prisma, userId);
    const row = await (this.prisma as any).financialStatement.findUnique({ where: { id }, select: STATEMENT_SELECT });
    if (!row || row.scopeType !== scope.type || row.scopeId !== scope.id) {
      throw new StatementAccessError('not_found');
    }
    if (row.uploadedById !== userId && !scope.isOrgAdmin) throw new StatementAccessError('not_allowed');
    await (this.prisma as any).financialStatement.delete({ where: { id } });
  }

  /**
   * Checks the new file against the stored previous year (own warnings) and against a stored
   * next year (warnings that belong on that newer row too), so either upload order is covered.
   */
  private async priorYearWarnings(
    scope: DataScope,
    nipKey: string,
    periodFrom: Date,
    periodTo: Date,
    parsed: ParsedStatement
  ): Promise<{ own: StatementWarning[]; forNextRow: StatementWarning[]; next: any | null }> {
    // Interim rows cover partial periods, so they never take part in the year-to-year check.
    const base = { scopeType: scope.type, scopeId: scope.id, nipKey, kind: 'annual' };
    const db = (this.prisma as any).financialStatement;
    const prev = await db.findFirst({ where: { ...base, periodTo: shiftDays(periodFrom, -1) }, select: STATEMENT_SELECT });
    const own = prev ? comparePriorYear(rowMetrics(prev), parsed.previousYearMetrics) : [];
    const next = await db.findFirst({ where: { ...base, periodFrom: shiftDays(periodTo, 1) }, select: STATEMENT_SELECT });
    const nextPrev = (next?.parsed as ParsedStatement | undefined)?.previousYearMetrics;
    const forNextRow = nextPrev ? comparePriorYear(parsed.metrics, nextPrev) : [];
    return { own, forNextRow, next: next ?? null };
  }
}
