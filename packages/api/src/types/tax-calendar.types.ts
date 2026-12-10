/**
 * Tax Calendar Types
 * Polish statutory tax payment deadlines
 */

export type TaxCategory = 'vat' | 'cit' | 'pit' | 'zus' | 'pcc' | 'dividend';
export type TaxFrequency = 'monthly' | 'annual';

export interface TaxDeadlineRule {
  name: string;
  day: number;
  category: TaxCategory;
  frequency: TaxFrequency;
  obligatory: boolean;
  /** For annual deadlines: which month (1-12) */
  month?: number;
  descriptionKey: string;
}

export interface TaxDeadline {
  id: string;
  /** Slug part of the id, e.g. 'pit-8ar' */
  ruleKey: string;
  /** Loop month (1-12) used in the id */
  ruleMonth: number;
  name: string;
  description: string;
  date: Date;
  originalDay: number;
  category: TaxCategory;
  frequency: TaxFrequency;
  obligatory: boolean;
}

export type TaxPeriod =
  | { kind: 'month'; year: number; month: number }
  | { kind: 'year'; year: number };

export interface TaxDeadlineFilters {
  year: number;
  month?: number;
  category?: TaxCategory;
}
