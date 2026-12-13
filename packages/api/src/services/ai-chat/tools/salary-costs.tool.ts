/**
 * get_salary_costs: salaries and board remuneration under uchwała, from the
 * best source (SalaryCostsService), always with source and caveats.
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import type { SalaryCosts, SalaryCostsService, SalarySource } from '../../year-result/salary-costs.service';
import { interimFreshness, warsawToday } from '../formatters';

const STALE_RZIS_DAYS = 30;
const pln = (n: number) => `${n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} PLN`;

const SOURCE_NAMES: Record<SalarySource, string> = { hr: 'HR module', rzis: 'interim RZiS', kpir: 'wFirma KPiR' };
const TYPE_NAMES: Record<string, string> = {
  employment: 'employment contracts (umowa o pracę)',
  board_resolution: 'board remuneration under uchwała',
  mandate_contract: 'mandate contracts (umowa zlecenie)',
  work_contract: 'contracts for specific work (umowa o dzieło)',
};
const BOARD_HINT =
  'To see board remuneration separately, record it in the HR module as a contract with payment type board_resolution (uchwała) and save the monthly payroll there.';

export function formatSalaryCosts(r: SalaryCosts, now: Date = new Date()): string {
  const what = r.kind === 'board_resolution' ? 'Board remuneration under uchwała' : 'Salary costs';
  const out: string[] = [`${what} ${r.year}:`];

  switch (r.level) {
    case 'hr':
      out.push(`- Gross paid: ${pln(r.gross)} (${r.count} payroll records)`);
      if (r.employerCost !== null) out.push(`- Total employer cost (incl. employer ZUS): ${pln(r.employerCost)}`);
      for (const [type, t] of Object.entries(r.byType)) {
        if (t) {
          const cost = t.employerCost === null ? '' : `, employer cost ${pln(t.employerCost)}`;
          out.push(`  - ${TYPE_NAMES[type] ?? type}: gross ${pln(t.gross)}${cost} (${t.count})`);
        }
      }
      out.push(
        'Source: payroll records saved in this app (HR module)',
        'Confidence: exact for what was recorded; this is only payroll recorded in this app, payments booked elsewhere are not included.',
      );
      break;
    case 'rzis': {
      out.push(
        `- Salaries, social insurance and other benefits year to date: ${pln(r.payrollYtd)}`,
        `Source: interim RZiS line B.III (as of ${r.asOf})`,
        'Confidence: exact accounting cost; it includes employer ZUS and board remuneration together with salaries.',
      );
      if (r.kind === 'board_resolution') {
        out.push('Board remuneration under uchwała is included in this line and cannot be separated from salaries here.', BOARD_HINT);
      }
      const { daysOld } = interimFreshness(r.asOf, now);
      if (daysOld > STALE_RZIS_DAYS) {
        out.push(`Warning: this RZiS is ${daysOld} days old, so later months are missing. Suggest exporting a fresh one.`);
      }
      break;
    }
    case 'kpir':
      out.push(
        `- Salaries (KPiR column): ${pln(r.salaries)}`,
        'Source: wFirma KPiR (salaries column)',
        'Confidence: exact for KPiR taxpayers; gross salaries as booked in the tax book.',
      );
      if (r.kind === 'board_resolution') out.push('The KPiR column does not separate board remuneration.', BOARD_HINT);
      break;
    case 'none':
      out.push(
        'No source has salary figures for this year: no payroll in the HR module, no interim RZiS with line B.III, and no KPiR salaries.',
        'Do not say that nothing was paid: this data is simply not visible here. Suggest uploading the interim RZiS from wFirma (paperclip in the chat) to see salary costs.',
      );
      if (r.kind === 'board_resolution') out.push(BOARD_HINT);
      break;
  }

  if (r.unavailable.length) out.push(`Unavailable right now: ${r.unavailable.map((s) => SOURCE_NAMES[s]).join(', ')}`);
  return out.join('\n');
}

export function createGetSalaryCostsTool(
  service: Pick<SalaryCostsService, 'get'>,
  userId: string,
  now: () => Date = () => new Date(),
): StructuredToolInterface {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async ({ year, kind }: { year?: number | null; kind?: 'all' | 'board_resolution' | null }) => {
      try {
        const fiscalYear = year ?? Number(warsawToday(now()).slice(0, 4));
        return formatSalaryCosts(await service.get(userId, fiscalYear, kind ?? 'all'), now());
      } catch (error) {
        logger.error('get_salary_costs failed', { error, userId });
        return 'Error: could not get salary costs right now.';
      }
    },
    {
      name: 'get_salary_costs',
      description:
        'THE tool for "how much did I pay in salaries", "wynagrodzenia", "ile zapłaciłem pensji", "сколько я заплатил зарплат", and for board remuneration under uchwała ("wynagrodzenie zarządu z uchwały", "выплаты по ухвале"): use kind "board_resolution" for the latter. Picks the source itself (HR module payroll, interim RZiS line B.III, wFirma KPiR) and labels it. Always repeat the source and caveats.',
      schema: z.object({
        year: z.number().int().min(2000).max(2100).nullable().optional().describe('Fiscal year; default is the current year'),
        kind: z.enum(['all', 'board_resolution']).nullable().optional().describe('"board_resolution" for board remuneration under uchwała'),
      }),
    },
  );
}
