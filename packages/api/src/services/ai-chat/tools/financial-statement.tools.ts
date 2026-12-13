/**
 * Financial Statement Tools
 * Read-only LangChain tools over the user's uploaded e-sprawozdanie (RZiS, bilans)
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { getFinancialStatementTranslations, Locale } from '../../../i18n';
import { normalizeNip } from '../../financial-statements/statement-parser';
import type { FinancialStatementService, StatementSummary } from '../../financial-statements/financial-statement.service';
import type { StatementLine } from '../../financial-statements/statement.types';
import {
  formatInterimResult,
  formatStatement,
  formatStatementComparison,
  formatStatementList,
  interimFreshness,
  payrollEstimate,
  warsawToday,
} from '../formatters';

export const FINANCIAL_STATEMENT_TOOL_NAMES = [
  'list_financial_statements',
  'get_financial_statement',
  'compare_financial_statements',
  'get_current_result',
] as const;

const SOURCE_NOTE =
  "Data comes from the e-sprawozdanie finansowe XML the user uploaded; the wFirma API cannot provide RZiS (income statement) or bilans (balance sheet). If nothing is stored, tell the user to upload the XML via the paperclip -> \"Sprawozdanie finansowe (XML)\" in the chat.";

/**
 * Instruction appended when no interim RZiS is stored: the user still gets an
 * answer, as a clearly labelled estimate from wFirma documents.
 */
export const NO_INTERIM_FALLBACK =
  "No interim RZiS, so give the user an estimate instead of only the steps: call get_financial_summary for {year} and report net sales minus booked expenses from wFirma documents. Say clearly that it is an estimate, not the accounting result (payroll, depreciation, ZUS and manual postings are not included), and never report taxes or ZUS as unpaid. Then offer the steps below for the exact result. If get_financial_summary is not available (wFirma not connected), give only the steps.";

/** Statements of more than one company (distinct NIP) cannot be mixed without an explicit choice. */
function companyChoice(rows: StatementSummary[], locale: Locale): string | null {
  const companies = new Map<string, string>();
  for (const r of rows) companies.set(normalizeNip(r.nip), r.companyName ?? '—');
  if (companies.size < 2) return null;
  const t = getFinancialStatementTranslations(locale);
  const lines = [...companies].map(([nip, name]) => `- ${name}${nip ? ` (NIP ${nip})` : ''}`);
  return [t.chooseCompany, ...lines].join('\n');
}

const findLine = (lines: StatementLine[] | undefined, code: string): StatementLine | undefined => {
  for (const line of lines ?? []) {
    if (line.code === code) return line;
    const nested = findLine(line.children, code);
    if (nested) return nested;
  }
  return undefined;
};

export function createFinancialStatementTools(
  service: Pick<FinancialStatementService, 'list' | 'getByYear' | 'compare' | 'getLatestInterim'>,
  userId: string,
  locale: Locale,
  now: () => Date = () => new Date(),
): StructuredToolInterface[] {
  const t = getFinancialStatementTranslations(locale);
  const fail = (error: unknown): string => {
    logger.error('Financial statement tool failed', { error });
    return `Error: ${t.errorFetch}`;
  };

  const listTool = (tool as any)(
    async () => {
      try {
        return formatStatementList(await service.list(userId), locale);
      } catch (error) {
        return fail(error);
      }
    },
    {
      name: FINANCIAL_STATEMENT_TOOL_NAMES[0],
      description: `List the financial statements (e-sprawozdanie) the user has uploaded: year, company, revenue and net result, plus any warnings. Use first for "what statements do I have", "za jakie lata mam sprawozdania". ${SOURCE_NOTE}`,
      schema: z.object({}),
    },
  );

  const getTool = (tool as any)(
    async ({ year, section, nip }: { year: number; section?: 'rzis' | 'bilans' | 'all' | null; nip?: string | null }) => {
      try {
        const rows = await service.getByYear(userId, year, nip || undefined);
        if (rows.length === 0) return t.notFoundForYear.replace('{year}', String(year));
        const choice = nip ? null : companyChoice(rows, locale);
        if (choice) return choice;
        return rows.map(r => formatStatement(r, section || 'all', locale)).join('\n\n');
      } catch (error) {
        return fail(error);
      }
    },
    {
      name: FINANCIAL_STATEMENT_TOOL_NAMES[1],
      description: `Get a stored financial statement for one fiscal year: RZiS (profit and loss) and/or bilans (balance sheet) with the previous-year column and change %. THE tool for "how did we close 2025", "wynik netto", "RZiS", "bilans", "итоги года". Pass nip only when the statements belong to several companies. Mention any warnings in the result. ${SOURCE_NOTE}`,
      schema: z.object({
        year: z.number().int().min(2000).max(2100).describe('Fiscal year, e.g. 2025'),
        section: z.enum(['rzis', 'bilans', 'all']).nullable().optional().describe('rzis = income statement, bilans = balance sheet, all (default)'),
        nip: z.string().nullable().optional().describe('Company NIP, only if several companies have statements'),
      }),
    },
  );

  const compareTool = (tool as any)(
    async ({ years, nip }: { years: number[]; nip?: string | null }) => {
      try {
        const rows = await service.compare(userId, years, nip || undefined);
        if (rows.length === 0) return t.noStatements;
        const choice = nip ? null : companyChoice(rows, locale);
        if (choice) return choice;
        const text = formatStatementComparison(rows, locale);
        const have = new Set(rows.map(r => r.fiscalYear));
        const missing = years.filter(y => !have.has(y)).map(y => t.notFoundForYear.replace('{year}', String(y)));
        return missing.length ? `${text}\n\n${missing.join('\n')}` : text;
      } catch (error) {
        return fail(error);
      }
    },
    {
      name: FINANCIAL_STATEMENT_TOOL_NAMES[2],
      description: `Compare key figures (revenue, operating/gross/net result, total assets, equity) across 2-5 fiscal years of the uploaded statements. Use for trends and "compare 2024 and 2025". Pass nip only when the statements belong to several companies. Mention any warnings in the result. ${SOURCE_NOTE}`,
      schema: z.object({
        years: z.array(z.number().int().min(2000).max(2100)).min(2).max(5).describe('Fiscal years to compare'),
        nip: z.string().nullable().optional().describe('Company NIP, only if several companies have statements'),
      }),
    },
  );

  const currentResultTool = (tool as any)(
    async ({ year, nip }: { year?: number | null; nip?: string | null }) => {
      try {
        const today = now();
        const fiscalYear = year ?? Number(warsawToday(today).slice(0, 4));
        const statement = await service.getLatestInterim(userId, fiscalYear, nip || undefined);
        if (!statement) {
          return [
            t.interimNone.replace('{year}', String(fiscalYear)),
            NO_INTERIM_FALLBACK.replace('{year}', String(fiscalYear)),
            t.interimHowTo,
          ].join('\n\n');
        }
        const lines = statement.parsed.incomeStatement?.children;
        const payroll = payrollEstimate(
          statement.periodTo,
          findLine(lines, 'B_III')?.current ?? null,
          findLine(lines, 'F')?.current ?? null,
        );
        return formatInterimResult(statement, { ...interimFreshness(statement.periodTo, today), payroll }, locale);
      } catch (error) {
        return fail(error);
      }
    },
    {
      name: FINANCIAL_STATEMENT_TOOL_NAMES[3],
      description:
        'Year-to-date profit or loss from the newest interim RZiS (wFirma XLSX export) the user uploaded: net result and main lines, the same period last year, and the as-of date. THE tool for "am I in profit or loss now", "how much did I earn this year", "jaki mam wynik w tym roku", "ile zarobiłem", "я в плюсе или в минусе", "сколько я заработал". It uses only the uploaded wFirma interim RZiS; if none is uploaded, follow its result and give the get_financial_summary estimate, labelled as an estimate. Always repeat the as-of date and the caveat about unposted documents; if the result says the data is old or missing, pass on the export steps.',
      schema: z.object({
        year: z.number().int().min(2000).max(2100).nullable().optional().describe('Fiscal year; default is the current year'),
        nip: z.string().nullable().optional().describe('Company NIP, only if several companies have statements'),
      }),
    },
  );

  return [listTool, getTool, compareTool, currentResultTool];
}
