/**
 * Financial Statement Formatter
 * Markdown for statements uploaded as e-sprawozdanie XML (RZiS, bilans, key metrics)
 */

import { getFinancialStatementTranslations, Locale, FinancialStatementTranslations } from '../../../i18n';
import type { StatementSummary, StatementWarning } from '../../financial-statements/financial-statement.service';
import type { KeyMetrics, ParsedStatement, StatementLine } from '../../financial-statements/statement.types';
import { formatNumber } from './expense.formatter';

export type StatementSection = 'rzis' | 'bilans' | 'all';
export type StatementWithParsed = StatementSummary & { parsed: ParsedStatement };

const MAX_DEPTH = 2; // top two tree levels

const cell = (text: string): string => text.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const money = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : formatNumber(n));

const INTL_LOCALE: Record<Locale, string> = { pl: 'pl-PL', en: 'en-US', ru: 'ru-RU' };

function changePercent(current: number | null, previous: number | null, locale: Locale): string {
  if (current === null || previous === null || previous === 0) return '';
  const ratio = (current - previous) / Math.abs(previous);
  return new Intl.NumberFormat(INTL_LOCALE[locale], {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  })
    .format(ratio)
    .replace(/\s/g, '');
}

function metricLabel(t: FinancialStatementTranslations, field: string): string {
  const labels: Record<string, string> = {
    revenue: t.metricRevenue,
    operatingResult: t.metricOperatingResult,
    grossResult: t.metricGrossResult,
    netResult: t.metricNetResult,
    totalAssets: t.metricTotalAssets,
    equity: t.metricEquity,
  };
  return labels[field] ?? field;
}

function warningText(w: StatementWarning, t: FinancialStatementTranslations): string {
  const base: Record<string, string> = {
    balance_mismatch: t.warnBalanceMismatch,
    net_result_not_found: t.warnNetResultNotFound,
    nip_mismatch: t.warnNipMismatch,
    prior_year_mismatch: t.warnPriorYearMismatch,
    result_mismatch: t.warnResultMismatch,
  };
  const text = base[w.code] ?? w.code;
  if (w.code === 'prior_year_mismatch' && w.details && w.details.field !== undefined) {
    const detail = t.priorYearDetail
      .replace('{field}', metricLabel(t, String(w.details.field)))
      .replace('{stored}', money(Number(w.details.stored)))
      .replace('{reported}', money(Number(w.details.reported)));
    return `${text} (${detail})`;
  }
  return text;
}

function warningsBlock(warnings: StatementWarning[], t: FinancialStatementTranslations): string {
  return warnings.map(w => `⚠️ ${warningText(w, t)}`).join('\n');
}

function collectRows(lines: StatementLine[], depth = 0): StatementLine[] {
  const out: StatementLine[] = [];
  for (const line of lines) {
    out.push(line);
    if (depth + 1 < MAX_DEPTH && line.children?.length) out.push(...collectRows(line.children, depth + 1));
  }
  return out;
}

function linesTable(lines: StatementLine[], t: FinancialStatementTranslations, locale: Locale): string {
  const rows = collectRows(lines).map(
    l => `| ${cell(l.label)} | ${money(l.current)} | ${money(l.previous)} | ${changePercent(l.current, l.previous, locale)} |`,
  );
  return [`| ${t.colItem} | ${t.colCurrent} | ${t.colPrevious} | ${t.colChange} |`, '|---|--:|--:|--:|', ...rows].join('\n');
}

function statementTitle(s: StatementSummary): string {
  const name = s.companyName ? `${s.companyName}${s.nip ? ` (NIP ${s.nip})` : ''}` : s.nip ? `NIP ${s.nip}` : '';
  return `${name ? `${name}, ` : ''}${s.periodFrom} – ${s.periodTo}`;
}

export function formatStatementList(list: StatementSummary[], locale: Locale): string {
  const t = getFinancialStatementTranslations(locale);
  if (list.length === 0) return t.noStatements;
  const rows = list.map(s => {
    const period =
      s.kind === 'interim'
        ? `${t.interimLabel.replace('{date}', displayDate(s.periodTo))} (${displayDate(s.periodFrom)} – ${displayDate(s.periodTo)})`
        : `${s.periodFrom} – ${s.periodTo}`;
    return `| ${s.fiscalYear} | ${cell(s.companyName ?? '—')} | ${s.nip ?? '—'} | ${period} | ${money(s.metrics.revenue)} | ${money(s.metrics.netResult)} |`;
  });
  const out = [
    `### ${t.listHeading}`,
    `| ${t.colYear} | ${t.colCompany} | NIP | ${t.colPeriod} | ${t.metricRevenue} | ${t.metricNetResult} |`,
    '|---|---|---|---|--:|--:|',
    ...rows,
  ];
  const warnings = list.flatMap(s => s.warnings.map(w => `⚠️ ${s.fiscalYear}: ${warningText(w, t)}`));
  if (warnings.length) out.push('', ...warnings);
  return out.join('\n');
}

export function formatStatement(s: StatementWithParsed, section: StatementSection, locale: Locale): string {
  const t = getFinancialStatementTranslations(locale);
  const out: string[] = [`## ${statementTitle(s)}`];

  const { incomeStatement, balanceSheet } = s.parsed;
  if ((section === 'rzis' || section === 'all') && incomeStatement?.children?.length) {
    out.push('', `### ${t.headingRzis}`, linesTable(incomeStatement.children, t, locale));
  }
  if ((section === 'bilans' || section === 'all') && balanceSheet) {
    out.push('', `### ${t.headingBilans}`, linesTable([balanceSheet.assets], t, locale), '', linesTable([balanceSheet.liabilities], t, locale));
  }
  const warnings = warningsBlock(s.warnings, t);
  if (warnings) out.push('', warnings);
  return out.join('\n');
}

const METRIC_FIELDS: Array<keyof KeyMetrics> = ['revenue', 'operatingResult', 'grossResult', 'netResult', 'totalAssets', 'equity'];

export function formatStatementComparison(list: StatementSummary[], locale: Locale): string {
  const t = getFinancialStatementTranslations(locale);
  if (list.length === 0) return t.noStatements;
  const rows = METRIC_FIELDS.map(
    f => `| ${metricLabel(t, f)} | ${list.map(s => money(s.metrics[f])).join(' | ')} |`,
  );
  const out = [
    `### ${t.comparisonHeading}`,
    `| ${t.colItem} | ${list.map(s => s.fiscalYear).join(' | ')} |`,
    `|---|${list.map(() => '--:').join('|')}|`,
    ...rows,
  ];
  const warnings = list.flatMap(s => s.warnings.map(w => `⚠️ ${s.fiscalYear}: ${warningText(w, t)}`));
  if (warnings.length) out.push('', ...warnings);
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Interim RZiS (wFirma XLSX): year-to-date result
// ---------------------------------------------------------------------------

const WARSAW_TZ = 'Europe/Warsaw';
const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_DAYS = 30;
const MONTH_LOCALE: Record<Locale, string> = { pl: 'pl-PL', en: 'en-GB', ru: 'ru-RU' };
/** Lines shown for an interim result; the `-` sub-rows (A_1, C_1, D_1) are left out. */
const INTERIM_CODES = ['A', 'B', 'B_I', 'B_II', 'B_III', 'B_IV', 'C', 'D', 'E', 'F'];

/** YYYY-MM-DD -> DD.MM.YYYY */
function displayDate(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${d}.${m}.${y}`;
}

/** Today's calendar date (YYYY-MM-DD) in Europe/Warsaw. */
export function warsawToday(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: WARSAW_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const utcDay = (ymd: string): number => {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

/** How old an interim statement ending on `periodTo` is, counted in Europe/Warsaw calendar days. */
export function interimFreshness(periodTo: string, now: Date): { daysOld: number; currentMonthCovered: boolean } {
  const today = warsawToday(now);
  return {
    daysOld: Math.round((utcDay(today) - utcDay(periodTo)) / DAY_MS),
    currentMonthCovered: periodTo.slice(0, 7) === today.slice(0, 7),
  };
}

export interface PayrollEstimate {
  fullMonths: number;
  monthlyPayroll: number;
  month: number;
  estimatedResult: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Payroll is usually booked once a month, so a statement ending mid-month misses the current month's
 * payroll. Estimates the result with one average month of payroll (B_III / ended months) deducted.
 * Null when `periodTo` is a month end, no month has ended yet, payroll is null or 0, or the net
 * result is null (a net result of 0 is a real figure and still gets an estimate).
 */
export function payrollEstimate(periodTo: string, payrollYtd: number | null, netResult: number | null): PayrollEstimate | null {
  if (!payrollYtd || netResult === null) return null;
  const [y, m, d] = periodTo.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d === lastDay) return null;
  const fullMonths = m - 1;
  if (fullMonths < 1) return null;
  const monthlyPayroll = round2(payrollYtd / fullMonths);
  return { fullMonths, monthlyPayroll, month: m, estimatedResult: round2(netResult - monthlyPayroll) };
}

function monthName(month: number, locale: Locale): string {
  return new Intl.DateTimeFormat(MONTH_LOCALE[locale], { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, month - 1, 1)));
}

function flattenLines(lines: StatementLine[]): StatementLine[] {
  return lines.flatMap(l => [l, ...flattenLines(l.children ?? [])]);
}

export interface InterimContext {
  daysOld: number;
  currentMonthCovered: boolean;
  payroll?: PayrollEstimate | null;
}

/** Year-to-date result from an interim RZiS: as-of date, main lines, caveat, staleness and export steps. */
export function formatInterimResult(s: StatementWithParsed, ctx: InterimContext, locale: Locale): string {
  const t = getFinancialStatementTranslations(locale);
  const company = s.companyName ? `${s.companyName}${s.nip ? ` (NIP ${s.nip})` : ''}: ` : '';
  const out: string[] = [`## ${company}${t.interimTitle.replace('{date}', displayDate(s.periodTo))}`];

  const byCode = new Map(flattenLines(s.parsed.incomeStatement?.children ?? []).map(l => [l.code, l]));
  const lines = INTERIM_CODES.map(c => byCode.get(c)).filter((l): l is StatementLine => !!l);
  if (lines.length) {
    const prev = s.parsed.header.previousPeriod;
    const currentCol = `${displayDate(s.periodFrom)} – ${displayDate(s.periodTo)}`;
    const previousCol = prev ? `${displayDate(prev.from)} – ${displayDate(prev.to)}` : t.colPrevious;
    const rows = lines.map(
      l => `| ${cell(l.label)} | ${money(l.current)} | ${money(l.previous)} | ${changePercent(l.current, l.previous, locale)} |`,
    );
    out.push('', `| ${t.colItem} | ${currentCol} | ${previousCol} | ${t.colChange} |`, '|---|--:|--:|--:|', ...rows);
  }

  if (ctx.payroll) {
    out.push(
      '',
      t.interimPayrollEstimate
        .replace('{month}', monthName(ctx.payroll.month, locale))
        .replace('{payroll}', money(ctx.payroll.monthlyPayroll))
        .replace('{result}', money(ctx.payroll.estimatedResult)),
    );
  }
  out.push('', `ℹ️ ${t.interimCaveat}`);
  if (ctx.daysOld > STALE_DAYS) out.push('', `⚠️ ${t.interimStale.replace('{days}', String(ctx.daysOld))}`, '', t.interimHowTo);
  const warnings = warningsBlock(s.warnings, t);
  if (warnings) out.push('', warnings);
  return out.join('\n');
}
