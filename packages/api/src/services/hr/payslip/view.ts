/**
 * Payslip view model: what a one-page Polish payslip says, built from a stored payroll record.
 * Pure: no I/O, no clock (generatedAt is passed in). Prints what is stored and never invents figures:
 * a null figure is "brak w pliku" on a wFirma row and "—" on our calculated row, never 0.
 */
import { formatNip } from './nip';

/** A stored amount: number, numeric string or Prisma Decimal; null = not known. */
export type Money = number | string | { toString(): string } | null;

export type PayslipContractType = 'employment' | 'mandate_contract' | 'work_contract' | 'board_resolution' | 'dividend';

export interface PayslipRecord {
  id: string;
  period: string;
  source: 'calculated' | 'wfirma';
  externalList: string;
  grossAmount: Money;
  bonuses: Money;
  deductions: Money;
  zusEmerytalne: Money;
  zusRentowe: Money;
  zusChorobowe: Money;
  zusZdrowotne: Money;
  zusEmerytalneEmployer: Money;
  zusRentoweEmployer: Money;
  zusWypadkowe: Money;
  zusFP: Money;
  zusFGSP: Money;
  zusEmployeeTotal: Money;
  zusEmployerTotal: Money;
  taxBase: Money;
  incomeTax: Money;
  netAmount: Money;
  totalEmployerCost: Money;
  paidAmount: Money;
  remainingAmount: Money;
  paidAt: Date | null;
  employee: { firstName: string; lastName: string };
  contract: { type: PayslipContractType } | null;
}

export interface Employer {
  name: string;
  nip: string | null;
}

export interface PayslipLine {
  label: string;
  value: string;
  indent?: boolean;
  bold?: boolean;
}

export interface PayslipView {
  title: string;
  header: PayslipLine[];
  body: PayslipLine[];
  /** Only on pages for someone who can write the record (the admin); never on an employee's own payslip. */
  employerCost: PayslipLine[] | null;
  footer: string;
}

const TITLES: Record<PayslipContractType, string> = {
  employment: 'Pasek wynagrodzeń',
  mandate_contract: 'Rozliczenie umowy',
  work_contract: 'Rozliczenie umowy',
  board_resolution: 'Wynagrodzenie z tytułu uchwały',
  dividend: 'Dywidenda',
};

const CONTRACT_LABELS: Record<PayslipContractType, string> = {
  employment: 'Umowa o pracę',
  mandate_contract: 'Umowa zlecenie',
  work_contract: 'Umowa o dzieło',
  board_resolution: 'Uchwała zarządu',
  dividend: 'Dywidenda',
};

function toNumber(v: Money): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(String(v));
  return Number.isFinite(n) ? n : null;
}

/** "5 000,00 zł": plain-space thousands, comma decimals. Not Intl: its narrow no-break spaces vary by Node version. */
export function formatPln(v: Money): string | null {
  const n = toNumber(v);
  if (n === null) return null;
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 && Number(Math.abs(n).toFixed(2)) !== 0 ? '-' : ''}${grouped},${dec} zł`;
}

function formatDate(d: Date): string {
  const p = (x: number) => String(x).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** Sum of parts; null when any part is unknown (a partial sum would be an invented figure). */
function sum(parts: Money[]): number | null {
  let total = 0;
  for (const p of parts) {
    const n = toNumber(p);
    if (n === null) return null;
    total += n;
  }
  return Math.round(total * 100) / 100;
}

function positive(v: Money): boolean {
  const n = toNumber(v);
  return n !== null && n > 0;
}

function payout(r: PayslipRecord, wfirma: boolean): PayslipLine {
  if (!wfirma) {
    // Our rows: the date the admin marked as paid.
    return r.paidAt ? { label: 'Wypłacono', value: formatDate(r.paidAt) } : { label: 'Wypłata', value: 'nie wypłacono' };
  }
  // wFirma rows: the stored date may be the import day, so only the status from the list is printed.
  const paid = toNumber(r.paidAmount) ?? 0;
  const remaining = toNumber(r.remainingAmount);
  if (paid > 0 && remaining !== null && remaining > 0) {
    return { label: 'Wypłata', value: `Wypłacono częściowo: ${formatPln(paid)}, pozostało: ${formatPln(remaining)}` };
  }
  if (r.paidAt || (paid > 0 && remaining === 0)) return { label: 'Wypłata', value: 'Wypłacono (wg listy płac)' };
  return { label: 'Wypłata', value: 'Nie wypłacono' };
}

export function buildPayslipView(
  record: PayslipRecord,
  employer: Employer,
  opts: { includeEmployerCost: boolean; generatedAt: Date },
): PayslipView {
  const wfirma = record.source === 'wfirma';
  const missing = wfirma ? 'brak w pliku' : '—';
  const money = (v: Money) => formatPln(v) ?? missing;
  const [year, month] = record.period.split('-');
  const type = record.contract?.type ?? null;
  const sourceText = wfirma ? `Lista płac wFirma ${record.externalList}`.trim() : 'Naliczenie w systemie';

  const header: PayslipLine[] = [
    { label: 'Pracodawca', value: employer.name },
    ...(employer.nip ? [{ label: 'NIP', value: formatNip(employer.nip) }] : []),
    { label: 'Pracownik', value: `${record.employee.firstName} ${record.employee.lastName}` },
    { label: 'Okres', value: `${month}/${year}` },
    ...(type ? [{ label: 'Umowa', value: CONTRACT_LABELS[type] }] : []),
    { label: 'Źródło', value: sourceText },
    { label: 'Wygenerowano', value: formatDate(opts.generatedAt) },
  ];

  const body: PayslipLine[] = [{ label: 'Wynagrodzenie brutto', value: money(record.grossAmount) }];
  // grossAmount already contains bonuses and has deductions subtracted: "w tym" lines, never +/- lines.
  if (positive(record.bonuses)) body.push({ label: 'w tym premie', value: money(record.bonuses), indent: true });
  if (!wfirma && positive(record.deductions)) {
    body.push({ label: 'w tym obniżenie wynagrodzenia', value: money(record.deductions), indent: true });
  }
  if (wfirma) {
    // The wFirma total may or may not include health insurance (differs by file): printed as one neutral line.
    body.push({ label: 'Składki ZUS pracownika (wg listy płac)', value: money(record.zusEmployeeTotal) });
  } else {
    body.push(
      { label: 'Składki ZUS pracownika', value: formatPln(sum([record.zusEmerytalne, record.zusRentowe, record.zusChorobowe])) ?? missing },
      { label: 'emerytalne', value: money(record.zusEmerytalne), indent: true },
      { label: 'rentowe', value: money(record.zusRentowe), indent: true },
      { label: 'chorobowe', value: money(record.zusChorobowe), indent: true },
      { label: 'Składka zdrowotna', value: money(record.zusZdrowotne) },
    );
  }
  body.push(
    { label: 'Podstawa opodatkowania', value: money(record.taxBase) },
    { label: 'Zaliczka na PIT', value: money(record.incomeTax) },
    { label: 'Do wypłaty', value: money(record.netAmount), bold: true },
    payout(record, wfirma),
  );

  const employerZus = wfirma
    ? record.zusEmployerTotal
    : sum([record.zusEmerytalneEmployer, record.zusRentoweEmployer, record.zusWypadkowe, record.zusFP, record.zusFGSP]);
  const employerCost = opts.includeEmployerCost
    ? [
        { label: 'Koszt pracodawcy', value: '', bold: true },
        { label: 'ZUS pracodawcy', value: money(employerZus) },
        { label: 'Łączny koszt', value: money(record.totalEmployerCost) },
      ]
    : null;

  const footerSource = wfirma ? `listy płac wFirma ${record.externalList}`.trim() : 'naliczenia w systemie';
  return {
    title: type ? TITLES[type] : 'Pasek wynagrodzeń',
    header,
    body,
    employerCost,
    footer: `Dokument wygenerowany w eKsięgowy AI na podstawie ${footerSource}.`,
  };
}
