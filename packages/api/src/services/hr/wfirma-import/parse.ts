import ExcelJS from 'exceljs';
import {
  HrFileError,
  type ContractRow,
  type EmployeeRow,
  type ParsedHrFile,
  type PayrollRow,
} from './types';

type Cell = string | number | Date | null;
type Table = { headers: string[]; rows: Cell[][] };

/** Header comparison key: trimmed, lowercase, without diacritics, single spaces. */
export function normalizeHeader(s: string): string {
  return s
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeContractNumber(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** "1/12/2026" (list number / month / year) → "2026-12". */
export function periodFromList(list: string): string | null {
  const m = /^\s*\d+\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})\s*$/.exec(list ?? '');
  if (!m) return null;
  const month = Number(m[1]);
  if (month < 1 || month > 12) return null;
  return `${m[2]}-${String(month).padStart(2, '0')}`;
}

function cellValue(v: unknown): Cell {
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((p) => p.text).join('');
    if ('result' in o) return cellValue(o.result);
    if ('text' in o) return cellValue(o.text);
  }
  return String(v);
}

function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

async function readTable(buffer: Buffer, fileName: string): Promise<Table> {
  if (fileName.toLowerCase().endsWith('.csv')) {
    const rows = parseCsv(buffer.toString('utf8').replace(/^\uFEFF/, ''));
    if (!rows.length) throw new HrFileError('invalid_file');
    return { headers: rows[0].map((h) => h.trim()), rows: rows.slice(1).map((r) => r.map((f) => (f.trim() === '' ? null : f))) };
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new HrFileError('invalid_file');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new HrFileError('invalid_file');
  const width = ws.columnCount;
  const read = (r: number): Cell[] => {
    const row = ws.getRow(r);
    return Array.from({ length: width }, (_, i) => cellValue(row.getCell(i + 1).value));
  };
  const headers = read(1).map((h) => (h == null ? '' : String(h).trim()));
  const rows: Cell[][] = [];
  for (let r = 2; r <= ws.rowCount; r++) rows.push(read(r));
  return { headers, rows };
}

function num(v: Cell): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return null;
  let s = v.replace(/[\s\u00a0]/g, '').replace(/zł|pln/gi, '');
  if (s === '') return null;
  // One kind of separator in groups of three is thousands ("1.234", "1,234,567"): amounts in zł have two decimals.
  if (/^-?\d{1,3}([.,])\d{3}(\1\d{3})*$/.test(s)) s = s.replace(/[.,]/g, '');
  // Otherwise the last separator is the decimal one: "1.234,56" (Polish) and "1,234.56" (US) both mean 1234.56.
  else if (s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function date(v: Cell): Date | null {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'number') return null;
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return null;
}

function text(v: Cell): string | null {
  if (v == null) return null;
  const s = (v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).trim();
  return s === '' ? null : s;
}

/** PESEL as 11 digits; a number cell lost the leading zero of people born 2000–2009. Anything else: null. */
function pesel(v: Cell): string | null {
  const s = typeof v === 'number' ? String(Math.trunc(v)).padStart(11, '0') : text(v)?.replace(/\s/g, '') ?? null;
  return s && /^\d{11}$/.test(s) ? s : null;
}

const REQUIRED = {
  employees: ['pesel', 'imie', 'nazwisko'],
  payroll: ['pracownik', 'lista plac', 'brutto', 'wyplata'],
  contracts: ['numer umowy', 'rodzaj'],
} as const;

export async function parseHrFile(buffer: Buffer, fileName: string): Promise<ParsedHrFile> {
  const table = await readTable(buffer, fileName);
  const index = new Map<string, number>();
  table.headers.forEach((h, i) => {
    const key = normalizeHeader(h);
    if (key && !index.has(key)) index.set(key, i);
  });
  const has = (keys: readonly string[]) => keys.every((k) => index.has(k));
  const col = (row: Cell[], key: string): Cell => {
    const i = index.get(key);
    return i === undefined ? null : (row[i] ?? null);
  };

  if (has(REQUIRED.employees)) {
    const rows: EmployeeRow[] = [];
    for (const r of table.rows) {
      const firstName = text(col(r, 'imie'));
      const lastName = text(col(r, 'nazwisko'));
      if (!firstName || !lastName) continue;
      const streetName = text(col(r, 'ulica'));
      const house = text(col(r, 'nr domu'));
      const flat = text(col(r, 'nr lokalu'));
      const street = streetName ? `${streetName}${house ? ` ${house}` : ''}${house && flat ? `/${flat}` : ''}` : null;
      rows.push({
        firstName,
        lastName,
        pesel: pesel(col(r, 'pesel')),
        dateOfBirth: date(col(r, 'data urodzenia')),
        email: text(col(r, 'adres e-mail')),
        phone: text(col(r, 'numer telefonu')),
        // A number cell has already lost digits (26-digit account in a double): never store it.
        bankAccount: typeof col(r, 'numer rachunku bankowego') === 'number' ? null : text(col(r, 'numer rachunku bankowego')),
        taxOffice: text(col(r, 'urzad skarbowy')),
        street,
        zip: text(col(r, 'kod pocztowy')),
        city: text(col(r, 'miasto')),
      });
    }
    return { kind: 'employees', rows };
  }

  if (has(REQUIRED.payroll)) {
    const hasTax = index.has('podatek');
    const hasZus = index.has('zus pracownika');
    const rows: PayrollRow[] = [];
    for (const r of table.rows) {
      const person = text(col(r, 'pracownik'));
      if (!person) continue;
      const list = text(col(r, 'lista plac')) ?? '';
      const paidDate = date(col(r, 'data wyplaty'));
      const period =
        periodFromList(list) ??
        (paidDate ? `${paidDate.getUTCFullYear()}-${String(paidDate.getUTCMonth() + 1).padStart(2, '0')}` : null);
      rows.push({
        person,
        paidDate,
        list,
        contractNumber: normalizeContractNumber(text(col(r, 'umowa')) ?? ''),
        period,
        paid: num(col(r, 'zaplacono')),
        remaining: num(col(r, 'pozostalo')),
        net: num(col(r, 'wyplata')) ?? 0,
        gross: num(col(r, 'brutto')) ?? 0,
        cost: num(col(r, 'koszt')) ?? num(col(r, 'brutto')) ?? 0,
        bonus: num(col(r, 'premia')),
        // An empty cell is "not in the file" (null) like a missing column, never a known 0.
        tax: hasTax ? num(col(r, 'podatek')) : null,
        zusEmployee: hasZus ? num(col(r, 'zus pracownika')) : null,
        zusEmployer: index.has('zus platnika') ? num(col(r, 'zus platnika')) : null,
      });
    }
    return { kind: 'payroll', rows, hasTax, hasZus };
  }

  if (has(REQUIRED.contracts)) {
    const rows: ContractRow[] = [];
    for (const r of table.rows) {
      const number = text(col(r, 'numer umowy'));
      const person = text(col(r, 'pracownik'));
      if (!number || !person) continue;
      rows.push({
        number: normalizeContractNumber(number),
        person,
        kindLabel: text(col(r, 'rodzaj')) ?? '',
        from: date(col(r, 'umowa od')),
        to: date(col(r, 'umowa do')),
        net: num(col(r, 'netto')),
        gross: num(col(r, 'brutto')),
        cost: num(col(r, 'koszt')),
      });
    }
    return { kind: 'contracts', rows };
  }

  throw new HrFileError('not_hr_file');
}
