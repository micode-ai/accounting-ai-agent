export type StatementVariant = 'inna' | 'mala' | 'mikro';
export type RzisFormValue = 'porownawczy' | 'kalkulacyjny' | null;

export interface StatementLine {
  code: string;
  label: string;
  current: number | null;
  previous: number | null;
  children?: StatementLine[];
}

export interface KeyMetrics {
  revenue: number | null;
  operatingResult: number | null;
  grossResult: number | null;
  netResult: number | null;
  totalAssets: number | null;
  equity: number | null;
}

export interface StatementHeader {
  periodFrom: string; // YYYY-MM-DD
  periodTo: string;
  variant: StatementVariant;
  rzisForm: RzisFormValue;
  unitMultiplier: 1 | 1000;
  schemaVersion: string | null;
  companyName: string | null;
  nip: string | null;
  krs: string | null;
  /** Interim (XLSX) statements only: the comparison period, or null when the file has none. */
  previousPeriod?: { from: string; to: string } | null;
}

export interface ParsedStatement {
  header: StatementHeader;
  balanceSheet: { assets: StatementLine; liabilities: StatementLine } | null;
  incomeStatement: StatementLine | null;
  metrics: KeyMetrics;
  previousYearMetrics: KeyMetrics;
  /** Attachment file names only; embedded content is never kept. */
  attachments: string[];
  warnings: string[];
}

export type StatementParseErrorCode = 'invalid_xml' | 'unsupported_format' | 'missing_period' | 'period_in_future';

export class StatementParseError extends Error {
  constructor(
    public readonly code: StatementParseErrorCode,
    message?: string,
    /** Set when a recognised statement variant is not supported (code 'unsupported_format'). */
    public readonly variant?: StatementVariant
  ) {
    super(message ?? code);
    this.name = 'StatementParseError';
  }
}
