import { parseHrFile, normalizeContractNumber, periodFromList } from '../parse';
import { HrFileError } from '../types';
import {
  xlsx, EMPLOYEE_HEADERS, employeeRow, PAYROLL_HEADERS, payrollRow, CONTRACT_HEADERS, contractRow,
} from '../test-helpers/fixtures';

describe('parseHrFile', () => {
  it('detects an employees export by headers regardless of column order', async () => {
    const reversed = [...EMPLOYEE_HEADERS].reverse();
    const buf = await xlsx(reversed, [[...employeeRow()].reverse()]);
    const parsed = await parseHrFile(buf, 'pracownicy_13122026.xlsx');
    expect(parsed.kind).toBe('employees');
    if (parsed.kind !== 'employees') return;
    expect(parsed.rows[0]).toMatchObject({
      firstName: 'Jan', lastName: 'Kowalski', pesel: '44051401359', email: 'jan@example.com',
      taxOffice: 'US Warszawa', street: 'Prosta 5/2', zip: '00-001', city: 'Warszawa',
    });
    expect(parsed.rows[0].dateOfBirth?.toISOString().slice(0, 10)).toBe('1944-05-14');
  });

  it('detects payroll and maps Wypłata→net, Brutto→gross, Koszt→cost', async () => {
    const parsed = await parseHrFile(await xlsx(PAYROLL_HEADERS, [payrollRow()]), 'Tabela_13122026.xlsx');
    expect(parsed.kind).toBe('payroll');
    if (parsed.kind !== 'payroll') return;
    expect(parsed.rows[0]).toMatchObject({
      person: 'Kowalski Jan', list: '1/12/2026', contractNumber: 'OZ 21/2026', period: '2026-12',
      net: 5500, gross: 6924.18, cost: 6924.18, paid: 5500, remaining: 0,
    });
  });

  it('payroll without Podatek/ZUS columns has hasTax=false, tax=null, zusEmployee=null', async () => {
    const parsed = await parseHrFile(await xlsx(PAYROLL_HEADERS, [payrollRow()]), 'a.xlsx');
    if (parsed.kind !== 'payroll') throw new Error('kind');
    expect(parsed.hasTax).toBe(false);
    expect(parsed.hasZus).toBe(false);
    expect(parsed.rows[0].tax).toBeNull();
    expect(parsed.rows[0].zusEmployee).toBeNull();
    expect(parsed.rows[0].zusEmployer).toBeNull();
  });

  it('payroll with Podatek and ZUS Pracownika columns fills tax and zusEmployee', async () => {
    const headers = [...PAYROLL_HEADERS, 'Podatek', 'ZUS Pracownika', 'ZUS Płatnika'];
    const parsed = await parseHrFile(
      await xlsx(headers, [payrollRow({ Podatek: 801, 'ZUS Pracownika': 623.18, 'ZUS Płatnika': 0 }, headers)]),
      'a.xlsx',
    );
    if (parsed.kind !== 'payroll') throw new Error('kind');
    expect(parsed.hasTax).toBe(true);
    expect(parsed.hasZus).toBe(true);
    expect(parsed.rows[0]).toMatchObject({ tax: 801, zusEmployee: 623.18, zusEmployer: 0 });
  });

  it('skips a totals row without Pracownik', async () => {
    const totals = payrollRow({ Pracownik: null, 'Lista płac': null, Umowa: null, 'Data wypłaty': null, Wypłata: 11000 });
    const parsed = await parseHrFile(await xlsx(PAYROLL_HEADERS, [payrollRow(), totals]), 'a.xlsx');
    expect(parsed.rows).toHaveLength(1);
  });

  it('period falls back to the month of Data wypłaty when Lista płac is malformed', async () => {
    const row = payrollRow({ 'Lista płac': 'x', 'Data wypłaty': new Date(Date.UTC(2026, 2, 31)) });
    const parsed = await parseHrFile(await xlsx(PAYROLL_HEADERS, [row]), 'a.xlsx');
    if (parsed.kind !== 'payroll') throw new Error('kind');
    expect(parsed.rows[0].period).toBe('2026-03');
  });

  it('period is null when both are missing', async () => {
    const row = payrollRow({ 'Lista płac': '', 'Data wypłaty': null });
    const parsed = await parseHrFile(await xlsx(PAYROLL_HEADERS, [row]), 'a.xlsx');
    if (parsed.kind !== 'payroll') throw new Error('kind');
    expect(parsed.rows[0].period).toBeNull();
  });

  it('detects contracts and keeps Rodzaj label and dates', async () => {
    const parsed = await parseHrFile(await xlsx(CONTRACT_HEADERS, [contractRow()]), 'Tabela_13122026.xlsx');
    expect(parsed.kind).toBe('contracts');
    if (parsed.kind !== 'contracts') return;
    expect(parsed.rows[0]).toMatchObject({
      number: 'OZ 21/2026', person: 'Kowalski Jan', kindLabel: 'umowa organu zarządzającego',
      net: 5500, gross: 6924.18, cost: 6924.18,
    });
    expect(parsed.rows[0].from?.toISOString().slice(0, 10)).toBe('2026-12-01');
    expect(parsed.rows[0].to?.toISOString().slice(0, 10)).toBe('2026-12-31');
  });

  it('parses a semicolon CSV with comma decimals', async () => {
    const csv = 'Pracownik;Data wypłaty;Lista płac;Umowa;Wypłata;Brutto;Koszt\r\nKowalski Jan;2026-12-01;1/12/2026;OZ 21/2026;5500,00;6924,18;6924,18\r\n';
    const parsed = await parseHrFile(Buffer.from('﻿' + csv, 'utf8'), 'lista.csv');
    if (parsed.kind !== 'payroll') throw new Error('kind ' + parsed.kind);
    expect(parsed.rows[0]).toMatchObject({ person: 'Kowalski Jan', gross: 6924.18, net: 5500, period: '2026-12' });
  });

  it('throws not_hr_file for an xlsx with unrelated headers', async () => {
    const buf = await xlsx(['Konto', 'Saldo'], [['100', 5]]);
    await expect(parseHrFile(buf, 'rzis.xlsx')).rejects.toMatchObject({ code: 'not_hr_file' });
  });

  it('throws invalid_file for bytes that are not a spreadsheet', async () => {
    await expect(parseHrFile(Buffer.from('not a zip'), 'x.xlsx')).rejects.toBeInstanceOf(HrFileError);
    await expect(parseHrFile(Buffer.from('not a zip'), 'x.xlsx')).rejects.toMatchObject({ code: 'invalid_file' });
  });
});

describe('helpers', () => {
  it('normalizeContractNumber collapses spaces', () => {
    expect(normalizeContractNumber(' OZ  21/2026 ')).toBe('OZ 21/2026');
  });
  it('periodFromList reads number/month/year', () => {
    expect(periodFromList('1/12/2026')).toBe('2026-12');
    expect(periodFromList('3/2/2025')).toBe('2025-02');
    expect(periodFromList('1/13/2026')).toBeNull();
    expect(periodFromList('')).toBeNull();
  });
});
