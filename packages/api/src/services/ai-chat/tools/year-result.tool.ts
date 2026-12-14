/**
 * estimate_year_result: THE tool for "how much did I earn this year".
 * The server picks the best source (YearResultService); this tool only words
 * the result for the model, always with its source and confidence.
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { getFinancialStatementTranslations, Locale } from '../../../i18n';
import type { YearResult, YearResultService, YearResultSource } from '../../year-result/year-result.service';
import { interimFreshness, warsawToday } from '../formatters';

/** An interim RZiS older than this many days is flagged as not covering the year. */
const STALE_RZIS_DAYS = 30;

const pln = (n: number) => `${n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} PLN`;

const SOURCE_NAMES: Record<YearResultSource, string> = {
  rzis: 'interim RZiS',
  kpir: 'wFirma KPiR',
  documents: 'wFirma documents',
  ksef: 'KSeF invoices',
  ai_budget: 'AI Budget business account',
};

const NO_UNPAID = 'Never say or report taxes, VAT, PIT or ZUS as unpaid or zero from this data: payments are not part of it.';
const NOT_ACCOUNTING = 'This is not the accounting result; never present it as profit from the books.';

export function formatYearResult(r: YearResult, howTo: string, now: Date = new Date()): string {
  const out: string[] = [`Year result ${r.year}:`];
  let staleRzis = false;

  switch (r.level) {
    case 'rzis':
      out.push(
        `- Net result year to date: ${pln(r.netResult)}`,
        ...(r.revenue !== null ? [`- Revenue: ${pln(r.revenue)}`] : []),
        `Source: interim RZiS from wFirma (as of ${r.asOf})`,
        'Confidence: exact (accounting result)',
        'Mention the as-of date and that documents posted after it (e.g. the current month payroll) are not included.',
      );
      {
        const { daysOld } = interimFreshness(r.asOf, now);
        if (daysOld > STALE_RZIS_DAYS) {
          staleRzis = true;
          out.push(`Warning: this RZiS is ${daysOld} days old, so it is not the result for the whole year so far. Say so plainly and suggest exporting a fresh one.`);
        }
      }
      break;
    case 'kpir':
      out.push(
        `- Income: ${pln(r.income)}`,
        `- Expenses (incl. salaries): ${pln(r.expense)}`,
        `- Income minus expenses: ${pln(r.result)}`,
        'Source: wFirma KPiR (tax book)',
        'Confidence: exact for KPiR taxpayers (tax result, not the accounting result)',
        NO_UNPAID,
      );
      break;
    case 'documents':
      out.push(
        `- Sales (net): ${pln(r.revenue)}`,
        `- Booked expenses (net): ${pln(r.expenses)}`,
        `- Sales minus booked expenses: ${pln(r.result)}`,
        'Source: wFirma documents (sales invoices and booked expenses)',
        'Confidence: estimate',
        'Missing: payroll, depreciation, ZUS and manual postings, so this is not the accounting result.',
        NOT_ACCOUNTING,
        NO_UNPAID,
      );
      break;
    case 'own_data': {
      if (r.ksef) {
        out.push(
          `- Sales invoices sent via KSeF (gross): ${pln(r.ksef.salesGross)} (${r.ksef.salesCount})`,
          `- Purchase invoices received via KSeF (gross): ${pln(r.ksef.purchasesGross)} (${r.ksef.purchasesCount})`,
        );
        if (r.ksef.otherCurrencies.length) {
          out.push(`- Also KSeF invoices in ${r.ksef.otherCurrencies.join(', ')}, not included in the PLN totals`);
        }
      }
      if (r.bank) {
        out.push(`- Business account expenses (AI Budget, PLN): ${pln(r.bank.totalPln)} (${r.bank.count})`);
        if (r.bank.otherCurrencies.length) {
          out.push(`- Also expenses in ${r.bank.otherCurrencies.join(', ')}, not included in the PLN total`);
        }
      }
      out.push(
        'Source: own data (KSeF invoices that passed through this app and the AI Budget business account)',
        'Confidence: rough (gross amounts; only documents that passed through this app; bank outflows may include taxes, ZUS and VAT)',
      );
      if (r.ksef && r.bank) {
        out.push('KSeF purchase invoices and business account expenses overlap (invoices are paid from that account): do not subtract both. Any profit figure from this data must be called gross and rough.');
      }
      if (!r.ksef) out.push('Missing: sales (no KSeF invoices this year); connect wFirma for a better estimate.');
      // A failed lookup is already listed as unavailable; otherwise say both reasons it can be missing.
      if (!r.bank && !r.unavailable.includes('ai_budget')) {
        out.push('Missing: business account expenses (no AI Budget business account: not connected, or no account labelled company)');
      }
      out.push(NOT_ACCOUNTING, NO_UNPAID);
      break;
    }
    case 'none':
      out.push(
        'No data source has figures for this year (no interim RZiS, wFirma not connected or empty, no KSeF invoices, no AI Budget business account).',
        'Ask the user for their approximate revenue and costs for the year, compute the difference and label it as based on their own figures.',
      );
      break;
  }

  if (r.unavailable.length) {
    out.push(`Unavailable right now: ${r.unavailable.map((s) => SOURCE_NAMES[s]).join(', ')}`);
  }
  if (r.level !== 'rzis' || staleRzis) {
    out.push('', 'For the exact accounting result the user can upload an interim RZiS:', howTo);
  }
  return out.join('\n');
}

export function createEstimateYearResultTool(
  service: Pick<YearResultService, 'estimate'>,
  userId: string,
  locale: Locale,
  now: () => Date = () => new Date(),
): StructuredToolInterface {
  const howTo = getFinancialStatementTranslations(locale).interimHowTo;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async ({ year }: { year?: number | null }) => {
      try {
        const fiscalYear = year ?? Number(warsawToday(now()).slice(0, 4));
        return formatYearResult(await service.estimate(userId, fiscalYear), howTo, now());
      } catch (error) {
        logger.error('estimate_year_result failed', { error, userId });
        return 'Error: could not estimate the year result right now.';
      }
    },
    {
      name: 'estimate_year_result',
      description:
        'THE tool for "how much did I earn this year", "profit", "wynik", "ile zarobiłem", "сколько я заработал", "am I in profit". Picks the best source itself (interim RZiS, wFirma KPiR, wFirma documents, KSeF and the AI Budget business account) and labels how exact it is. Always repeat the source and confidence; never present an estimate as the accounting result.',
      schema: z.object({
        year: z.number().int().min(2000).max(2100).nullable().optional().describe('Fiscal year; default is the current year'),
      }),
    },
  );
}
