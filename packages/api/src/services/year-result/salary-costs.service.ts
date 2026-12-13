/**
 * Salary costs for "how much did I pay in salaries / board remuneration under
 * uchwała". Sources in order, stopping at the first with figures:
 * interim RZiS line B.III -> in-app HR payroll records (HR first for board
 * remuneration, which only it reports separately) -> wFirma KPiR salaries
 * column -> none. Each source fails soft.
 */

import { logger } from '../../utils/logger';

export type SalaryKind = 'all' | 'board_resolution';

export interface HrTypeTotals {
  gross: number;
  /** Null when the caller may not see employer cost (organization member). */
  employerCost: number | null;
  count: number;
}

/** HR payroll totals for the year, keyed by contract PaymentType. */
export interface HrTotals {
  byType: Partial<Record<string, HrTypeTotals>>;
}

export interface SalaryCostsSources {
  hr(userId: string, year: number): Promise<HrTotals>;
  /** RZiS line B.III (salaries, social insurance and other benefits) year to date. */
  rzisPayroll(userId: string, year: number): Promise<{ payrollYtd: number | null; periodTo: string } | null>;
  wfirmaConnected(userId: string): Promise<boolean>;
  kpirSalaries(userId: string, year: number): Promise<number>;
}

export type SalarySource = 'hr' | 'rzis' | 'kpir';

export type SalaryCosts = { year: number; kind: SalaryKind; unavailable: SalarySource[] } & (
  | { level: 'hr'; gross: number; employerCost: number | null; count: number; byType: HrTotals['byType'] }
  | { level: 'rzis'; payrollYtd: number; asOf: string }
  | { level: 'kpir'; salaries: number }
  | { level: 'none' }
);

const round2 = (n: number) => Math.round(n * 100) / 100;

export class SalaryCostsService {
  constructor(private readonly sources: SalaryCostsSources) {}

  async get(userId: string, year: number, kind: SalaryKind): Promise<SalaryCosts> {
    const unavailable: SalarySource[] = [];
    const attempt = async <T>(source: SalarySource, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (error) {
        logger.warn('Salary costs source unavailable', { userId, year, source, error });
        unavailable.push(source);
        return undefined;
      }
    };
    const base = { year, kind, unavailable };

    const fromHr = async (): Promise<SalaryCosts | null> => {
      const hr = await attempt('hr', () => this.sources.hr(userId, year));
      if (!hr) return null;
      const types = Object.entries(hr.byType).filter(
        ([type, t]) => t && t.count > 0 && (kind === 'all' || type === 'board_resolution'),
      );
      if (!types.length) return null;
      const sum = types.reduce(
        (acc, [, t]) => ({
          gross: acc.gross + t!.gross,
          employerCost: acc.employerCost === null || t!.employerCost === null ? null : acc.employerCost + t!.employerCost,
          count: acc.count + t!.count,
        }),
        { gross: 0, employerCost: 0 as number | null, count: 0 },
      );
      return {
        ...base, level: 'hr', gross: round2(sum.gross), employerCost: sum.employerCost === null ? null : round2(sum.employerCost), count: sum.count,
        byType: Object.fromEntries(types),
      };
    };
    const fromRzis = async (): Promise<SalaryCosts | null> => {
      const rzis = await attempt('rzis', () => this.sources.rzisPayroll(userId, year));
      if (!rzis || rzis.payrollYtd === null) return null;
      return { ...base, level: 'rzis', payrollYtd: round2(rzis.payrollYtd), asOf: rzis.periodTo };
    };

    // The RZiS is the accounting total; the HR module may hold only some payrolls. It wins only
    // for board remuneration, which nothing else reports separately.
    const order = kind === 'all' ? [fromRzis, fromHr] : [fromHr, fromRzis];
    for (const level of order) {
      const result = await level();
      if (result) return result;
    }

    const connected = await attempt('kpir', () => this.sources.wfirmaConnected(userId));
    if (connected) {
      const salaries = await attempt('kpir', () => this.sources.kpirSalaries(userId, year));
      if (salaries) return { ...base, level: 'kpir', salaries: round2(salaries) };
    }

    return { ...base, level: 'none' };
  }
}
