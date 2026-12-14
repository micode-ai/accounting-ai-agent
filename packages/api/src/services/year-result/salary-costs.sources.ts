/**
 * Real data sources for SalaryCostsService.
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import type { CredentialsService } from '../credentials.service';
import type { FinancialStatementService } from '../financial-statements/financial-statement.service';
import type { StatementLine } from '../financial-statements/statement.types';
import type { WFirmaIntegrationService } from '../wfirma';
import type { HrTotals, SalaryCostsSources } from './salary-costs.service';
import { knownNoKpir, readKpir, type KpirNoneCache } from './kpir-none';

export interface SalaryCostsSourceDeps {
  statements: Pick<FinancialStatementService, 'getLatestInterim'>;
  credentials: Pick<CredentialsService, 'getWFirmaCredentials'>;
  wfirmaFor(userId: string): Promise<Pick<WFirmaIntegrationService, 'getTaxRegisters'>>;
  prisma: { payrollRecord: Pick<PrismaClient['payrollRecord'], 'findMany'> };
  /** HR access of the caller: payroll totals count only employees its aggregate filter allows. */
  hrAccessFor(userId: string): Promise<{ historyWhere: Prisma.EmployeeWhereInput; canCreate?: boolean }>;
  /** False when the user's plan has no wFirma requests left. */
  canCallWFirma?(userId: string): Promise<boolean>;
  onWFirmaCall?(userId: string): Promise<void>;
  /** Remembers "no KPiR" (full accounting) so it is not asked again. */
  cache?: KpirNoneCache;
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const round2 = (n: number) => Math.round(n * 100) / 100;

function findLine(lines: StatementLine[] | undefined, code: string): StatementLine | undefined {
  for (const line of lines ?? []) {
    if (line.code === code) return line;
    const nested = findLine(line.children, code);
    if (nested) return nested;
  }
  return undefined;
}

export function createSalaryCostsSources(deps: SalaryCostsSourceDeps): SalaryCostsSources {
  return {
    async hr(userId, year) {
      const access = await deps.hrAccessFor(userId);
      // A member sees only their own card: that is not the company's salary cost, so the chain moves on.
      if (access.canCreate === false) return { byType: {} };
      const rows = await deps.prisma.payrollRecord.findMany({
        where: { employee: access.historyWhere, period: { startsWith: `${year}-` } },
        select: { grossAmount: true, totalEmployerCost: true, contract: { select: { type: true } } },
      });
      const byType: HrTotals['byType'] = {};
      for (const r of rows) {
        const type = r.contract.type;
        const t = byType[type] ?? { gross: 0, employerCost: 0, count: 0 };
        t.gross = round2(t.gross + num(r.grossAmount)); // gross already includes bonuses
        t.employerCost = round2((t.employerCost ?? 0) + num(r.totalEmployerCost));
        t.count++;
        byType[type] = t;
      }
      return { byType };
    },

    async rzisPayroll(userId, year) {
      const s = await deps.statements.getLatestInterim(userId, year);
      if (!s) return null;
      return { payrollYtd: findLine(s.parsed.incomeStatement?.children, 'B_III')?.current ?? null, periodTo: s.periodTo };
    },

    async wfirmaConnected(userId) {
      // Not the presence of a service: the factory falls back to an env-configured default account.
      return (await deps.credentials.getWFirmaCredentials(userId)) !== null;
    },

    async kpirSalaries(userId, year) {
      const companyId = (await deps.credentials.getWFirmaCredentials(userId))?.companyId ?? null;
      if (await knownNoKpir(deps.cache, userId, companyId, year)) return 0;
      if (deps.canCallWFirma && !(await deps.canCallWFirma(userId))) {
        throw new Error('wFirma plan limit reached');
      }
      await deps.onWFirmaCall?.(userId);
      const wf = await deps.wfirmaFor(userId);
      return readKpir(deps.cache, userId, companyId, year, 0, async () => {
        const { sums, totalSums } = await wf.getTaxRegisters({ year });
        const last = totalSums?.[totalSums.length - 1];
        if (last) return num(last.expenseSalaries);
        return sums.reduce((acc, s) => acc + num(s.expenseSalaries), 0);
      });
    },
  };
}
