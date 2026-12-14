/**
 * Pure payroll calculation engine for Polish employment contracts.
 *
 * Supports five contract / income types:
 *   1. Umowa o prace          (employment contract)
 *   2. Umowa zlecenie         (mandate / civil-law contract)
 *   3. Umowa o dzielo         (work / task contract)
 *   4. Uchwala zarzadu        (board resolution remuneration)
 *   5. Dywidenda              (dividend payout)
 *
 * This module is intentionally free of side effects: no database access,
 * no logging, no I/O. It only depends on {@link TaxConfig} from the
 * sibling tax-config module.
 *
 * All monetary values are in PLN. Intermediate rounding follows the
 * official Polish payroll rules:
 *   - ZUS contributions: rounded to 2 decimal places (grosze)
 *   - Tax base (podstawa opodatkowania): rounded to nearest integer
 *   - Income tax (zaliczka PIT): rounded to nearest integer
 *   - Final net / employer cost: rounded to 2 decimal places
 */

import { TaxConfig } from './tax-config';
import type { PaymentType } from '@prisma/client';

// ---------------------------------------------------------------------------
// Result interface
// ---------------------------------------------------------------------------

/** Breakdown of a single payroll calculation. */
export interface PayrollCalculation {
  /** Gross salary / wynagrodzenie brutto (PLN) */
  gross: number;

  /** ZUS contributions paid by the employee / skladki pracownika */
  zusEmployee: {
    /** Skladka emerytalna */
    emerytalne: number;
    /** Skladka rentowa */
    rentowe: number;
    /** Skladka chorobowa */
    chorobowe: number;
    /** Skladka zdrowotna */
    zdrowotne: number;
    /** Suma skladek pracownika */
    total: number;
  };

  /** ZUS contributions paid by the employer / skladki pracodawcy */
  zusEmployer: {
    /** Skladka emerytalna */
    emerytalne: number;
    /** Skladka rentowa */
    rentowe: number;
    /** Skladka wypadkowa */
    wypadkowe: number;
    /** Fundusz Pracy */
    fp: number;
    /** FGSP */
    fgsp: number;
    /** Suma skladek pracodawcy */
    total: number;
  };

  /** Tax base / podstawa opodatkowania (PLN, rounded to integer) */
  taxBase: number;

  /** Income tax advance / zaliczka na podatek dochodowy (PLN, rounded to integer) */
  incomeTax: number;

  /** Net salary / wynagrodzenie netto (PLN) */
  net: number;

  /** Total employer cost / calkowity koszt pracodawcy (PLN) */
  totalEmployerCost: number;
}

/** Per-payroll options. */
export interface PayrollOptions {
  /** The employee filed PIT-2: the monthly reduction (kwota zmniejszajaca) is applied. Default true. */
  pit2?: boolean;
  /** Employment only: tax base already earned at this payer since 1 January (before this month). */
  ytdTaxBase?: number;
  /** Mandate only: ZUS base already earned this year (for the annual emerytalne/rentowe cap). */
  ytdIncome?: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Round a number to 2 decimal places (grosze).
 *
 * @param n - Value to round
 * @returns Value rounded to 2 decimal places
 */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * PIT advance for employment (art. 32): 12% while the tax base earned at this
 * payer since 1 January stays within the first bracket, 32% on the excess.
 * The monthly reduction applies only with PIT-2.
 *
 * @param taxBase    - Tax base of this month (already rounded to integer)
 * @param ytdTaxBase - Tax base earned at this payer earlier this year
 * @returns Income tax advance rounded to nearest integer, floored at 0
 */
function calculateProgressivePit(taxBase: number, config: TaxConfig, ytdTaxBase: number, pit2: boolean): number {
  if (taxBase <= 0) return 0;
  const { firstBracketRate, secondBracketRate, bracketThreshold, monthlyReduction } = config.pit;
  const inFirst = Math.min(taxBase, Math.max(bracketThreshold - ytdTaxBase, 0));
  const tax = inFirst * firstBracketRate + (taxBase - inFirst) * secondBracketRate - (pit2 ? monthlyReduction : 0);
  return Math.max(Math.round(tax), 0);
}

/**
 * PIT advance for art. 13 pkt 7 and 8 income (board remuneration, umowa
 * zlecenie, umowa o dzielo; art. 41 ust. 1): the lowest scale rate (12%) all
 * year, without the 32% bracket; the monthly reduction applies only with PIT-2.
 */
function calculateFlatPit(taxBase: number, config: TaxConfig, pit2: boolean): number {
  if (taxBase <= 0) return 0;
  const tax = taxBase * config.pit.firstBracketRate - (pit2 ? config.pit.monthlyReduction : 0);
  return Math.max(Math.round(tax), 0);
}

/**
 * Compute ZUS social contributions (emerytalne + rentowe + chorobowe) for the
 * employee side, respecting the annual contribution cap.
 *
 * The cap (roczna podstawa wymiaru skladek) applies only to emerytalne and
 * rentowe. Once the year-to-date income crosses the limit, those two
 * contributions drop to zero for the excess portion. Chorobowe is not capped.
 *
 * @param gross      - Monthly gross salary
 * @param config     - Tax configuration
 * @param ytdIncome  - Year-to-date income BEFORE this month (default 0)
 * @returns Object with individual contribution amounts and the social total
 *          (emerytalne + rentowe + chorobowe, excluding zdrowotne)
 */
function calculateZusSocialEmployee(
  gross: number,
  config: TaxConfig,
  ytdIncome: number = 0,
): { emerytalne: number; rentowe: number; chorobowe: number; socialTotal: number } {
  const limit = config.zusAnnualLimit;
  const rates = config.zusEmployee;

  // Determine how much of this month's gross is subject to the cap
  let cappedBase: number;

  if (ytdIncome >= limit) {
    // Already exceeded the annual limit - no emerytalne/rentowe this month
    cappedBase = 0;
  } else if (ytdIncome + gross > limit) {
    // Partially within the limit
    cappedBase = limit - ytdIncome;
  } else {
    // Fully within the limit
    cappedBase = gross;
  }

  const emerytalne = round2(cappedBase * rates.emerytalne);
  const rentowe = round2(cappedBase * rates.rentowe);

  // Chorobowe is NOT subject to the annual cap
  const chorobowe = round2(gross * rates.chorobowe);

  const socialTotal = round2(emerytalne + rentowe + chorobowe);

  return { emerytalne, rentowe, chorobowe, socialTotal };
}

/**
 * Compute ZUS social contributions for the employer side, respecting
 * the annual contribution cap on emerytalne + rentowe.
 *
 * @param gross      - Monthly gross salary
 * @param config     - Tax configuration
 * @param ytdIncome  - Year-to-date income BEFORE this month (default 0)
 * @returns Object with individual contribution amounts and total
 */
function calculateZusSocialEmployer(
  gross: number,
  config: TaxConfig,
  ytdIncome: number = 0,
): { emerytalne: number; rentowe: number; wypadkowe: number; fp: number; fgsp: number; total: number } {
  const limit = config.zusAnnualLimit;
  const rates = config.zusEmployer;

  let cappedBase: number;

  if (ytdIncome >= limit) {
    cappedBase = 0;
  } else if (ytdIncome + gross > limit) {
    cappedBase = limit - ytdIncome;
  } else {
    cappedBase = gross;
  }

  const emerytalne = round2(cappedBase * rates.emerytalne);
  const rentowe = round2(cappedBase * rates.rentowe);

  // wypadkowe, FP, FGSP are not subject to the annual cap
  const wypadkowe = round2(gross * rates.wypadkowe);
  const fp = round2(gross * rates.fp);
  const fgsp = round2(gross * rates.fgsp);

  const total = round2(emerytalne + rentowe + wypadkowe + fp + fgsp);

  return { emerytalne, rentowe, wypadkowe, fp, fgsp, total };
}

/**
 * Build a zeroed-out ZUS employee breakdown.
 */
function zeroZusEmployee(): PayrollCalculation['zusEmployee'] {
  return { emerytalne: 0, rentowe: 0, chorobowe: 0, zdrowotne: 0, total: 0 };
}

/**
 * Build a zeroed-out ZUS employer breakdown.
 */
function zeroZusEmployer(): PayrollCalculation['zusEmployer'] {
  return { emerytalne: 0, rentowe: 0, wypadkowe: 0, fp: 0, fgsp: 0, total: 0 };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Calculate payroll for an employment contract (umowa o prace).
 *
 * Full ZUS social + health contributions apply. PIT is calculated with
 * standard KUP (250 PLN) and the monthly tax-free reduction (300 PLN).
 *
 * Calculation flow:
 *   1. ZUS spoleczne pracownika (emerytalne + rentowe + chorobowe)
 *   2. Zdrowotne = 9% of (gross - ZUS spoleczne)
 *   3. Podstawa opodatkowania = gross - ZUS spoleczne - KUP  (rounded)
 *   4. Zaliczka PIT = podstawa * stawka - 300 PLN           (rounded)
 *   5. Netto = gross - ZUS spoleczne - zdrowotne - PIT
 *   6. Koszt pracodawcy = gross + ZUS pracodawcy
 *
 * @param gross      - Monthly gross salary in PLN
 * @param config     - Tax configuration for the fiscal year
 * @param ytdIncome  - Year-to-date gross income before this month (for ZUS cap)
 * @returns Full payroll breakdown
 */
export function calculateEmploymentPayroll(
  gross: number,
  config: TaxConfig,
  ytdIncome: number = 0,
  opts: PayrollOptions = {},
): PayrollCalculation {
  // 1. ZUS spoleczne - employee
  const social = calculateZusSocialEmployee(gross, config, ytdIncome);

  // 2. Zdrowotne = 9% of (gross - ZUS spoleczne)
  const healthBase = gross - social.socialTotal;
  const zdrowotne = round2(healthBase * config.zusEmployee.zdrowotne);

  // Employee ZUS total (spoleczne + zdrowotne)
  const zusEmployeeTotal = round2(social.socialTotal + zdrowotne);

  // 3. Tax base: gross - ZUS spoleczne - KUP (standard 250 PLN)
  const taxBase = Math.round(gross - social.socialTotal - config.kup.standard);

  // 4. PIT: 12% / 32% against the year-to-date tax base at this payer
  const incomeTax = calculateProgressivePit(taxBase, config, opts.ytdTaxBase ?? 0, opts.pit2 ?? true);

  // 5. Net
  const net = round2(gross - social.socialTotal - zdrowotne - incomeTax);

  // 6. Employer ZUS
  const employer = calculateZusSocialEmployer(gross, config, ytdIncome);

  // 7. Total employer cost
  const totalEmployerCost = round2(gross + employer.total);

  return {
    gross,
    zusEmployee: {
      emerytalne: social.emerytalne,
      rentowe: social.rentowe,
      chorobowe: social.chorobowe,
      zdrowotne,
      total: zusEmployeeTotal,
    },
    zusEmployer: employer,
    taxBase,
    incomeTax,
    net,
    totalEmployerCost,
  };
}

/**
 * Calculate payroll for a mandate contract (umowa zlecenie).
 *
 * Same ZUS treatment as employment contract (full social + health).
 * KUP is calculated as a percentage of gross (default 20%, or 50% for
 * copyright / prawa autorskie).
 *
 * Calculation flow:
 *   1. ZUS spoleczne pracownika
 *   2. Zdrowotne = 9% of (gross - ZUS spoleczne)
 *   3. KUP = gross * costRate
 *   4. Podstawa = gross - ZUS spoleczne - KUP  (rounded)
 *   5. Zaliczka PIT = podstawa * stawka - 300  (rounded)
 *   6. Netto = gross - ZUS spoleczne - zdrowotne - PIT
 *   7. Koszt pracodawcy = gross + ZUS pracodawcy
 *
 * @param gross     - Monthly gross amount in PLN
 * @param config    - Tax configuration
 * @param costRate  - KUP rate as decimal (0.20 = 20%, 0.50 = 50% copyright)
 * @returns Full payroll breakdown
 */
export function calculateMandatePayroll(
  gross: number,
  config: TaxConfig,
  costRate: number = 0.20,
  opts: PayrollOptions = {},
): PayrollCalculation {
  // 1. ZUS spoleczne - employee (annual cap shared with other contribution titles at this payer)
  const social = calculateZusSocialEmployee(gross, config, opts.ytdIncome ?? 0);

  // 2. Zdrowotne
  const healthBase = gross - social.socialTotal;
  const zdrowotne = round2(healthBase * config.zusEmployee.zdrowotne);

  const zusEmployeeTotal = round2(social.socialTotal + zdrowotne);

  // 3. KUP = (gross - employee social ZUS) * costRate (art. 22 ust. 9 pkt 4; 20%, or 50% for copyright)
  const kup = round2((gross - social.socialTotal) * costRate);

  // 4. Tax base
  const taxBase = Math.round(gross - social.socialTotal - kup);

  // 5. PIT: flat 12%, reduction only with PIT-2
  const incomeTax = calculateFlatPit(taxBase, config, opts.pit2 ?? true);

  // 6. Net
  const net = round2(gross - social.socialTotal - zdrowotne - incomeTax);

  // 7. Employer ZUS
  const employer = calculateZusSocialEmployer(gross, config, opts.ytdIncome ?? 0);

  const totalEmployerCost = round2(gross + employer.total);

  return {
    gross,
    zusEmployee: {
      emerytalne: social.emerytalne,
      rentowe: social.rentowe,
      chorobowe: social.chorobowe,
      zdrowotne,
      total: zusEmployeeTotal,
    },
    zusEmployer: employer,
    taxBase,
    incomeTax,
    net,
    totalEmployerCost,
  };
}

/**
 * Calculate payroll for a work/task contract (umowa o dzielo).
 *
 * NO ZUS contributions at all (neither social nor health).
 * KUP is calculated as a percentage of gross (default 20%, or 50% for
 * copyright / prawa autorskie).
 *
 * Calculation flow:
 *   1. ZUS = 0 (all components)
 *   2. KUP = gross * costRate
 *   3. Podstawa = gross - KUP  (rounded)
 *   4. Zaliczka PIT = podstawa * stawka - 300  (rounded)
 *   5. Netto = gross - PIT
 *   6. Koszt pracodawcy = gross (no employer ZUS)
 *
 * @param gross     - Contract amount in PLN
 * @param config    - Tax configuration
 * @param costRate  - KUP rate as decimal (0.20 = 20%, 0.50 = 50% copyright)
 * @returns Full payroll breakdown
 */
export function calculateWorkContractPayroll(
  gross: number,
  config: TaxConfig,
  costRate: number = 0.20,
  opts: PayrollOptions = {},
): PayrollCalculation {
  // No ZUS at all
  const kup = round2(gross * costRate);
  const taxBase = Math.round(gross - kup);
  const incomeTax = calculateFlatPit(taxBase, config, opts.pit2 ?? true);
  const net = round2(gross - incomeTax);

  return {
    gross,
    zusEmployee: zeroZusEmployee(),
    zusEmployer: zeroZusEmployer(),
    taxBase,
    incomeTax,
    net,
    totalEmployerCost: gross,
  };
}

/**
 * Calculate payroll for board resolution remuneration (uchwala zarzadu).
 *
 * No ZUS social contributions (emerytalne / rentowe / chorobowe = 0).
 * YES zdrowotne = 9% of gross.
 * Standard KUP of 250 PLN applies.
 * PIT with monthly reduction of 300 PLN.
 *
 * Calculation flow:
 *   1. ZUS spoleczne = 0
 *   2. Zdrowotne = 9% of gross
 *   3. Podstawa = gross - KUP (250 PLN)  (rounded)
 *   4. Zaliczka PIT = podstawa * stawka - 300  (rounded)
 *   5. Netto = gross - zdrowotne - PIT
 *   6. Koszt pracodawcy = gross (no employer ZUS)
 *
 * @param gross   - Monthly remuneration in PLN
 * @param config  - Tax configuration
 * @returns Full payroll breakdown
 */
export function calculateBoardResolutionPayroll(
  gross: number,
  config: TaxConfig,
  opts: PayrollOptions = {},
): PayrollCalculation {
  // No ZUS social
  const zdrowotne = round2(gross * config.zusEmployee.zdrowotne);

  // KUP standard 250 PLN
  const taxBase = Math.round(gross - config.kup.standard);

  // PIT: flat 12% (art. 13 pkt 7), reduction only with PIT-2
  const incomeTax = calculateFlatPit(taxBase, config, opts.pit2 ?? true);

  // Net
  const net = round2(gross - zdrowotne - incomeTax);

  return {
    gross,
    zusEmployee: {
      emerytalne: 0,
      rentowe: 0,
      chorobowe: 0,
      zdrowotne,
      total: zdrowotne,
    },
    zusEmployer: zeroZusEmployer(),
    taxBase,
    incomeTax,
    net,
    totalEmployerCost: gross,
  };
}

/**
 * Calculate payroll for dividend distribution (dywidenda).
 *
 * No ZUS at all. Flat 19% tax (zryczaltowany podatek dochodowy).
 * No KUP, no deductions, no monthly reduction.
 *
 * Calculation flow:
 *   1. ZUS = 0
 *   2. Podatek = gross * 19%
 *   3. Netto = gross - podatek = gross * 81%
 *   4. Koszt = gross
 *
 * @param gross   - Dividend amount in PLN
 * @param config  - Tax configuration
 * @returns Full payroll breakdown
 */
/**
 * One month for a contract type: the dispatch shared by our payroll calculation and the
 * reconciliation check. `ytd` is what was earned at this payer since 1 January, before this month.
 */
export function calculateForContract(
  type: PaymentType,
  gross: number,
  config: TaxConfig,
  costRate: number,
  pit2: boolean,
  ytd: { income: number; taxBase: number },
): PayrollCalculation {
  switch (type) {
    case 'employment':
      return calculateEmploymentPayroll(gross, config, ytd.income, { ytdTaxBase: ytd.taxBase, pit2 });
    case 'mandate_contract':
      return calculateMandatePayroll(gross, config, costRate, { pit2, ytdIncome: ytd.income });
    case 'work_contract':
      return calculateWorkContractPayroll(gross, config, costRate, { pit2 });
    case 'board_resolution':
      return calculateBoardResolutionPayroll(gross, config, { pit2 });
    case 'dividend':
      return calculateDividendPayroll(gross, config);
    default:
      throw new Error(`Unsupported contract type: ${type as string}`);
  }
}

export function calculateDividendPayroll(
  gross: number,
  config: TaxConfig,
): PayrollCalculation {
  // Flat tax withheld by the payer is rounded to full zloty (Ordynacja podatkowa art. 63)
  const incomeTax = Math.round(gross * config.dividendTaxRate);
  const net = round2(gross - incomeTax);

  return {
    gross,
    zusEmployee: zeroZusEmployee(),
    zusEmployer: zeroZusEmployer(),
    taxBase: gross,
    incomeTax,
    net,
    totalEmployerCost: gross,
  };
}
