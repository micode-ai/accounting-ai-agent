import ExcelJS from 'exceljs';

export type FixtureValue = number | string | null | { formula: string; result: number };
export type FixtureRow = [string, FixtureValue];

export const DEFAULT_ROWS: FixtureRow[] = [
  ['A. Przychody podstawowej działalności operacyjnej', 100000],
  ['  - zmiana stanu produktów', 0],
  ['B. Koszty podstawowej działalności operacyjnej', 80000],
  ['  I. Amortyzacja', 0],
  ['  II. Zużycie materiałów i energii', 5000],
  ['  III. Wynagrodzenia, ubezpieczenia społeczne i inne świadczenia', 70000],
  ['  IV. Pozostałe koszty', 5000],
  ['C. Pozostałe przychody operacyjne', 100],
  ['  - aktualizacja wartości aktywów', 0],
  ['D. Pozostałe koszty operacyjne', 300],
  ['  - aktualizacja wartości aktywów', 0],
  ['E. Podatek dochodowy', 1000],
  ['F. Zysk/strata netto (A-B+C-D-E)', 18800],
];

export interface InterimXlsxOptions {
  current?: [string, string];
  previous?: [string, string] | null;
  rows?: FixtureRow[];
}

/** Builds a wFirma-like interim RZiS workbook. The previous column holds numeric values halved. */
export async function buildInterimXlsx(opts: InterimXlsxOptions = {}): Promise<Buffer> {
  const current = opts.current ?? ['2026-01-01', '2026-12-12'];
  const previous = opts.previous === undefined ? ['2025-01-01', '2025-12-12'] : opts.previous;
  const rows = opts.rows ?? DEFAULT_ROWS;

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('RZiS');
  const header: string[] = ['Grupa', `Okres bieżący (od ${current[0]} do ${current[1]})`];
  if (previous) header.push(`Okres poprzedni (od ${previous[0]} do ${previous[1]})`);
  sheet.addRow(header);
  for (const [label, value] of rows) {
    const row: ExcelJS.CellValue[] = [label, value];
    if (previous) row.push(typeof value === 'number' ? value / 2 : value);
    sheet.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
