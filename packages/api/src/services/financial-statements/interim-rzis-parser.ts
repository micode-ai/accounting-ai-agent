import ExcelJS from 'exceljs';
import { labelFor } from './statement-labels';
import { assertSafeXlsx } from './xlsx-guard';
import {
  KeyMetrics,
  ParsedStatement,
  StatementLine,
  StatementParseError,
} from './statement.types';

const MAX_ROWS = 200;
const PERIOD_RE = /od (\d{4}-\d{2}-\d{2}) do (\d{4}-\d{2}-\d{2})/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const UNSUPPORTED_LABEL = /^((V|VI|VII|VIII)\.|[G-L]\.)/;
const ROMAN_ONE = /^I\./;
const ROMAN_TO_CODE: Record<string, string> = { 'I.': 'B_I', 'II.': 'B_II', 'III.': 'B_III', 'IV.': 'B_IV' };
const TOP_LEVEL = ['A', 'B', 'C', 'D', 'E', 'F'];
const SUB_OF: Record<string, string> = { A: 'A_1', C: 'C_1', D: 'D_1' };

interface Row {
  code: string;
  current: number | null;
  previous: number | null;
}

function isValidDate(ymd: string): boolean {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

function parsePeriod(value: unknown): { from: string; to: string } | null {
  const match = PERIOD_RE.exec(cellText(value));
  if (!match) return null;
  const [, from, to] = match;
  if (!YMD.test(from) || !YMD.test(to) || !isValidDate(from) || !isValidDate(to) || from > to) return null;
  return { from, to };
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    const v = value as { richText?: Array<{ text: string }>; text?: unknown; result?: unknown };
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if (typeof v.text === 'string') return v.text;
    if (v.result !== undefined) return cellText(v.result);
  }
  return '';
}

function toAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? round2(value) : null;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[\s\u00a0]/g, '').replace(',', '.');
    if (cleaned === '') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? round2(n) : null;
  }
  if (value && typeof value === 'object' && 'result' in value) {
    return toAmount((value as { result: unknown }).result);
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Maps a trimmed label to a line code; `lastTop` resolves the positional `-` rows. */
function codeFor(label: string, lastTop: string | null): string | null {
  const top = /^([A-F])\./.exec(label);
  if (top) return top[1];
  const roman = /^(I|II|III|IV)\./.exec(label);
  if (roman) return ROMAN_TO_CODE[roman[0]];
  if (label.startsWith('-') && lastTop && SUB_OF[lastTop]) return SUB_OF[lastTop];
  return null;
}

function metricsOf(rows: Map<string, Row>, column: 'current' | 'previous'): KeyMetrics {
  return {
    revenue: rows.get('A')?.[column] ?? null,
    operatingResult: null,
    grossResult: null,
    netResult: rows.get('F')?.[column] ?? null,
    totalAssets: null,
    equity: null,
  };
}

export async function parseInterimRzis(buffer: Buffer): Promise<ParsedStatement> {
  await assertSafeXlsx(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new StatementParseError('invalid_xml', 'Could not read XLSX');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new StatementParseError('unsupported_format', 'Workbook has no sheets');
  if (sheet.rowCount > MAX_ROWS) {
    throw new StatementParseError('unsupported_format', `More than ${MAX_ROWS} rows`);
  }

  const headerRow = sheet.getRow(1);
  const current = parsePeriod(headerRow.getCell(2).value);
  if (!current) throw new StatementParseError('missing_period');
  const previous = parsePeriod(headerRow.getCell(3).value);

  const rows = new Map<string, Row>();
  let lastTop: string | null = null;
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const label = cellText(row.getCell(1).value).trim();
    if (!label) continue;
    // "I." is both the roman numeral under B (amortyzacja) and a mala/inna top-level letter.
    const romanOneUnderB = ROMAN_ONE.test(label) && lastTop === 'B';
    if (UNSUPPORTED_LABEL.test(label) && !romanOneUnderB) {
      throw new StatementParseError('unsupported_format', 'Only the micro-entity layout is supported');
    }
    const code = codeFor(label, lastTop);
    if (!code) continue;
    if (TOP_LEVEL.includes(code)) lastTop = code;
    if (rows.has(code)) continue;
    rows.set(code, {
      code,
      current: toAmount(row.getCell(2).value),
      previous: previous ? toAmount(row.getCell(3).value) : null,
    });
  }

  if (!rows.has('A') || !rows.has('F')) {
    throw new StatementParseError('unsupported_format', 'Missing A. or F. row');
  }

  const line = (code: string): StatementLine => {
    const row = rows.get(code)!;
    return { code, label: labelFor(code), current: row.current, previous: row.previous };
  };
  const children: StatementLine[] = [];
  for (const code of TOP_LEVEL) {
    if (!rows.has(code)) continue;
    const node = line(code);
    const subs = (code === 'B' ? ['B_I', 'B_II', 'B_III', 'B_IV'] : SUB_OF[code] ? [SUB_OF[code]] : []).filter((c) =>
      rows.has(c)
    );
    if (subs.length > 0) node.children = subs.map(line);
    children.push(node);
  }

  const warnings: string[] = [];
  const v = (code: string) => rows.get(code)?.current ?? 0;
  const f = rows.get('F')!.current;
  if (f !== null && Math.abs(v('A') - v('B') + v('C') - v('D') - v('E') - f) > 1) warnings.push('result_mismatch');

  return {
    header: {
      periodFrom: current.from,
      periodTo: current.to,
      previousPeriod: previous,
      variant: 'mikro',
      rzisForm: null,
      unitMultiplier: 1,
      schemaVersion: 'wfirma-xlsx',
      companyName: null,
      nip: null,
      krs: null,
    },
    balanceSheet: null,
    incomeStatement: { code: 'RZiS', label: 'RZiS', current: null, previous: null, children },
    metrics: metricsOf(rows, 'current'),
    previousYearMetrics: metricsOf(rows, 'previous'),
    attachments: [],
    warnings,
  };
}
