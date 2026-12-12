import type { PrismaClient } from '@prisma/client';
import { resolveDataScope, type DataScope } from '../scope';
import { parseStatement, normalizeNip } from './statement-parser';
import type { KeyMetrics, ParsedStatement, StatementVariant } from './statement.types';

export type StatementWarningCode = 'balance_mismatch' | 'net_result_not_found' | 'nip_mismatch' | 'prior_year_mismatch';

export interface StatementWarning {
  code: StatementWarningCode;
  details?: Record<string, number | string>;
}

export interface StatementSummary {
  id: string;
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
}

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

const storedWarnings = (row: any): StatementWarning[] =>
  (((row.parsed as ParsedStatement | null)?.warnings ?? []) as string[]).map(code => ({
    code: code as StatementWarningCode,
  }));

export class FinancialStatementService {
  private readonly prisma: PrismaClient;
  private readonly getCompanyNip: (userId: string) => Promise<string | null>;

  constructor(deps: FinancialStatementDeps) {
    this.prisma = deps.prisma;
    this.getCompanyNip = deps.getCompanyNip;
  }

  async upload(userId: string, xml: string, fileName: string | null): Promise<StatementSummary> {
    const parsed = await parseStatement(xml);
    const scope = await resolveDataScope(this.prisma, userId);
    const { header, metrics } = parsed;
    const nipKey = normalizeNip(header.nip);
    const periodFrom = toDate(header.periodFrom);
    const periodTo = toDate(header.periodTo);
    const fiscalYear = periodTo.getUTCFullYear();

    const key = { scopeType: scope.type, scopeId: scope.id, nipKey, periodFrom, periodTo };
    const existing = await (this.prisma as any).financialStatement.findUnique({
      where: { scopeType_scopeId_nipKey_periodFrom_periodTo: key },
    });
    if (existing && existing.uploadedById !== userId && !scope.isOrgAdmin) {
      throw new StatementAccessError('not_allowed');
    }

    const warnings: StatementWarning[] = parsed.warnings.map(code => ({ code: code as StatementWarningCode }));

    const companyNip = normalizeNip(await this.getCompanyNip(userId));
    if (companyNip && nipKey && companyNip !== nipKey) {
      warnings.push({ code: 'nip_mismatch', details: { statement: nipKey, company: companyNip } });
    }
    warnings.push(...(await this.priorYearWarnings(scope, nipKey, periodFrom, periodTo, parsed)));

    const data = {
      fiscalYear,
      variant: header.variant,
      rzisForm: header.rzisForm,
      unitMultiplier: header.unitMultiplier,
      schemaVersion: header.schemaVersion,
      companyName: header.companyName,
      nip: header.nip,
      krs: header.krs,
      revenue: metrics.revenue,
      operatingResult: metrics.operatingResult,
      grossResult: metrics.grossResult,
      netResult: metrics.netResult,
      totalAssets: metrics.totalAssets,
      equity: metrics.equity,
      parsed: { ...parsed, warnings: warnings.map(w => w.code) } as any,
      rawXml: xml,
      fileName,
      uploadedById: userId,
    };

    const row = await (this.prisma as any).financialStatement.upsert({
      where: { scopeType_scopeId_nipKey_periodFrom_periodTo: key },
      create: { ...key, ...data },
      update: data,
    });
    return toSummary(row ?? { ...key, ...data }, warnings, !!existing);
  }

  async list(userId: string): Promise<StatementSummary[]> {
    const scope = await resolveDataScope(this.prisma, userId);
    const rows = await (this.prisma as any).financialStatement.findMany({
      where: { scopeType: scope.type, scopeId: scope.id },
      orderBy: { periodTo: 'desc' },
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
      where: { scopeType: scope.type, scopeId: scope.id, fiscalYear: year, ...(nip ? { nipKey: normalizeNip(nip) } : {}) },
      orderBy: { periodTo: 'desc' },
    });
    return rows.map((r: any) => ({ ...toSummary(r, storedWarnings(r)), parsed: r.parsed as ParsedStatement }));
  }

  async compare(userId: string, years: number[], nip?: string): Promise<StatementSummary[]> {
    const scope = await resolveDataScope(this.prisma, userId);
    const rows = await (this.prisma as any).financialStatement.findMany({
      where: {
        scopeType: scope.type,
        scopeId: scope.id,
        fiscalYear: { in: years },
        ...(nip ? { nipKey: normalizeNip(nip) } : {}),
      },
      orderBy: { periodTo: 'asc' },
    });
    return rows.map((r: any) => toSummary(r, storedWarnings(r)));
  }

  async delete(userId: string, id: string): Promise<void> {
    const scope = await resolveDataScope(this.prisma, userId);
    const row = await (this.prisma as any).financialStatement.findUnique({ where: { id } });
    if (!row || row.scopeType !== scope.type || row.scopeId !== scope.id) {
      throw new StatementAccessError('not_found');
    }
    if (row.uploadedById !== userId && !scope.isOrgAdmin) throw new StatementAccessError('not_allowed');
    await (this.prisma as any).financialStatement.delete({ where: { id } });
  }

  /** Checks the new file against the stored previous year, and against a stored next year (either upload order). */
  private async priorYearWarnings(
    scope: DataScope,
    nipKey: string,
    periodFrom: Date,
    periodTo: Date,
    parsed: ParsedStatement
  ): Promise<StatementWarning[]> {
    const base = { scopeType: scope.type, scopeId: scope.id, nipKey };
    const out: StatementWarning[] = [];
    const prev = await (this.prisma as any).financialStatement.findFirst({
      where: { ...base, periodTo: shiftDays(periodFrom, -1) },
    });
    if (prev) out.push(...comparePriorYear(rowMetrics(prev), parsed.previousYearMetrics));
    const next = await (this.prisma as any).financialStatement.findFirst({
      where: { ...base, periodFrom: shiftDays(periodTo, 1) },
    });
    const nextPrev = (next?.parsed as ParsedStatement | undefined)?.previousYearMetrics;
    if (nextPrev) out.push(...comparePriorYear(parsed.metrics, nextPrev));
    return out;
  }
}
