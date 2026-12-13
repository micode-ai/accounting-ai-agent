import ExcelJS from 'exceljs';

/** Builds an xlsx buffer with a header row and data rows (fictional data only). */
export async function xlsx(headers: string[], rows: unknown[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Worksheet');
  ws.addRow(headers);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const EMPLOYEE_HEADERS = [
  'Imię', 'Nazwisko', 'Drugie imię', 'PESEL', 'Nazwisko rodowe', 'Imię matki', 'Imię ojca', 'Obywatelstwo',
  'Data urodzenia', 'Miejsce urodzenia', 'Numer dowodu', 'Adres e-mail', 'Numer telefonu',
  'Numer rachunku bankowego', 'Identyfikator dla ZUS', 'Identyfikator podatkowy', 'Oddział NFZ', 'Urząd skarbowy',
  'Inny rodzaj dokumentu identyfikacyjnego', 'Numer identyfikacyjny', 'Dokument wydany w państwie',
  'Stopień niepełnosprawności', 'Uprawnienia do emerytury i renty', 'Ulica', 'Nr domu', 'Nr lokalu', 'Kod pocztowy',
  'Miasto', 'Gmina', 'Poczta', 'Powiat', 'Województwo',
];

export function employeeRow(o: Record<string, unknown> = {}): unknown[] {
  const v: Record<string, unknown> = {
    'Imię': 'Jan', 'Nazwisko': 'Kowalski', 'PESEL': '44051401359', 'Obywatelstwo': 'polskie',
    'Data urodzenia': new Date(Date.UTC(1944, 4, 14)), 'Adres e-mail': 'jan@example.com',
    'Urząd skarbowy': 'US Warszawa', 'Ulica': 'Prosta', 'Nr domu': 5, 'Nr lokalu': 2, 'Kod pocztowy': '00-001',
    'Miasto': 'Warszawa', ...o,
  };
  return EMPLOYEE_HEADERS.map((h) => v[h] ?? null);
}

export const PAYROLL_HEADERS = [
  'Pracownik', 'Data wypłaty', 'Lista płac', 'Umowa', 'Zapłacono', 'Pozostało', 'Wypłata', 'Brutto', 'Koszt',
  'Wyn. zasadnicze', 'Premia', 'Nadgodziny',
];

export function payrollRow(o: Record<string, unknown> = {}, headers = PAYROLL_HEADERS): unknown[] {
  const v: Record<string, unknown> = {
    'Pracownik': 'Kowalski Jan', 'Data wypłaty': new Date(Date.UTC(2026, 11, 1)), 'Lista płac': '1/12/2026',
    'Umowa': 'OZ 21/2026', 'Zapłacono': 5500, 'Pozostało': 0, 'Wypłata': 5500, 'Brutto': 6924.18, 'Koszt': 6924.18,
    'Wyn. zasadnicze': 0, 'Premia': 0, 'Nadgodziny': 0, ...o,
  };
  return headers.map((h) => v[h] ?? null);
}

export const CONTRACT_HEADERS = [
  'Lp.', 'Numer umowy', 'Pracownik', 'Rodzaj', 'Umowa od', 'Umowa do', 'Czas trwania', 'Netto', 'Brutto', 'Koszt',
];

export function contractRow(o: Record<string, unknown> = {}): unknown[] {
  const v: Record<string, unknown> = {
    'Lp.': 1, 'Numer umowy': 'OZ 21/2026', 'Pracownik': 'Kowalski Jan', 'Rodzaj': 'umowa organu zarządzającego',
    'Umowa od': new Date(Date.UTC(2026, 11, 1)), 'Umowa do': new Date(Date.UTC(2026, 11, 31)), 'Czas trwania': '1M',
    'Netto': 5500, 'Brutto': 6924.18, 'Koszt': 6924.18, ...o,
  };
  return CONTRACT_HEADERS.map((h) => v[h] ?? null);
}
