import type { PrismaClient } from '@prisma/client';
import { HrAdminOnlyError, type HrAccess } from '../hr-access';

/** Column order of wFirma's employee export / "Importuj z pliku" (scheme "Eksport danych pracowników"). */
export const WFIRMA_EMPLOYEE_HEADERS = [
  'Imię', 'Nazwisko', 'Drugie imię', 'PESEL', 'Nazwisko rodowe', 'Imię matki', 'Imię ojca', 'Obywatelstwo',
  'Data urodzenia', 'Miejsce urodzenia', 'Numer dowodu', 'Adres e-mail', 'Numer telefonu',
  'Numer rachunku bankowego', 'Identyfikator dla ZUS', 'Identyfikator podatkowy', 'Oddział NFZ', 'Urząd skarbowy',
  'Inny rodzaj dokumentu identyfikacyjnego', 'Numer identyfikacyjny', 'Dokument wydany w państwie',
  'Stopień niepełnosprawności', 'Uprawnienia do emerytury i renty', 'Ulica', 'Nr domu', 'Nr lokalu', 'Kod pocztowy',
  'Miasto', 'Gmina', 'Poczta', 'Powiat', 'Województwo',
] as const;

/**
 * RFC 4180 cell; values a spreadsheet would run as a formula are prefixed with an apostrophe.
 * A leading + or - followed by a digit is a phone number or amount, kept as is for wFirma's importer.
 */
function cell(v: string | null | undefined): string {
  if (v == null || v === '') return '';
  let s = String(v);
  if (/^[=@\t\r]/.test(s) || /^[+-](?!\d)/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== String(v) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Employees of the caller's scope as a CSV that wFirma's employee import accepts. Admin only. */
export async function exportEmployeesCsv(access: HrAccess, prisma: PrismaClient): Promise<string> {
  if (!access.canCreate) throw new HrAdminOnlyError();
  const employees = await prisma.employee.findMany({
    where: access.aggregateWhere,
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    select: {
      firstName: true, lastName: true, pesel: true, dateOfBirth: true, email: true, phone: true, bankAccount: true,
      taxOffice: true, street: true, zip: true, city: true,
    },
  });
  const lines = [WFIRMA_EMPLOYEE_HEADERS.join(',')];
  for (const e of employees) {
    const values: Record<string, string | null> = {
      'Imię': e.firstName,
      'Nazwisko': e.lastName,
      'PESEL': e.pesel,
      'Data urodzenia': e.dateOfBirth ? e.dateOfBirth.toISOString().slice(0, 10) : null,
      'Adres e-mail': e.email,
      'Numer telefonu': e.phone,
      'Numer rachunku bankowego': e.bankAccount,
      'Urząd skarbowy': e.taxOffice,
      'Ulica': e.street,
      'Kod pocztowy': e.zip,
      'Miasto': e.city,
    };
    lines.push(WFIRMA_EMPLOYEE_HEADERS.map((h) => cell(values[h])).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
