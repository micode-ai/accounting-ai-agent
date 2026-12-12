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
  const rows = list.map(
    s =>
      `| ${s.fiscalYear} | ${cell(s.companyName ?? '—')} | ${s.nip ?? '—'} | ${s.periodFrom} – ${s.periodTo} | ${money(s.metrics.revenue)} | ${money(s.metrics.netResult)} |`,
  );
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
