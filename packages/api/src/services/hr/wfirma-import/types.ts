/** Rows parsed from the wFirma HR exports (Kadry → Pracownicy / Umowy / Listy płac → Pozycje). */

export type HrFileKind = 'employees' | 'contracts' | 'payroll';

export interface EmployeeRow {
  firstName: string;
  lastName: string;
  pesel: string | null;
  dateOfBirth: Date | null;
  email: string | null;
  phone: string | null;
  bankAccount: string | null;
  taxOffice: string | null;
  street: string | null;
  zip: string | null;
  city: string | null;
}

export interface ContractRow {
  number: string;
  person: string;
  kindLabel: string;
  from: Date | null;
  to: Date | null;
  net: number | null;
  gross: number | null;
  cost: number | null;
}

export interface PayrollRow {
  person: string;
  paidDate: Date | null;
  list: string;
  contractNumber: string;
  /** YYYY-MM; null when neither the list number nor the pay date gives one */
  period: string | null;
  paid: number | null;
  remaining: number | null;
  net: number;
  gross: number;
  cost: number;
  bonus: number | null;
  /** null = column not in the file */
  tax: number | null;
  zusEmployee: number | null;
  zusEmployer: number | null;
}

export type ParsedHrFile =
  | { kind: 'employees'; rows: EmployeeRow[] }
  | { kind: 'contracts'; rows: ContractRow[] }
  | { kind: 'payroll'; rows: PayrollRow[]; hasTax: boolean; hasZus: boolean };

export type HrFileErrorCode = 'not_hr_file' | 'invalid_file';

export class HrFileError extends Error {
  constructor(readonly code: HrFileErrorCode) {
    super(code === 'not_hr_file' ? 'The file is not a wFirma HR export' : 'The file cannot be read');
    this.name = 'HrFileError';
  }
}
