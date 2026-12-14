import { Prisma } from '@prisma/client';
import { buildPayslipView, formatPln, type Employer, type PayslipRecord, type PayslipView } from '../view';

const GEN = new Date('2026-12-14T08:00:00Z'); // 09:00 in Warsaw
const EMPLOYER = { name: 'Firma Testowa Sp. z o.o.', nip: '5260250274' };

function calc(o: Partial<PayslipRecord> = {}): PayslipRecord {
  return {
    id: '0b9f2c1e-0000-4000-8000-000000000001', period: '2026-11', source: 'calculated', externalList: '',
    grossAmount: 5000, bonuses: 0, deductions: 0,
    zusEmerytalne: 488, zusRentowe: 75, zusChorobowe: 122.5, zusZdrowotne: 388.31,
    zusEmerytalneEmployer: 488, zusRentoweEmployer: 325, zusWypadkowe: 83.5, zusFP: 122.5, zusFGSP: 5,
    zusEmployeeTotal: null, zusEmployerTotal: null, taxBase: 4064, incomeTax: 300,
    netAmount: 3626.19, totalEmployerCost: 6024, paidAmount: null, remainingAmount: null, paidAt: null,
    employee: { firstName: 'Anna', lastName: 'Testowa' }, contract: { type: 'employment' },
    ...o,
  };
}

function wf(o: Partial<PayslipRecord> = {}): PayslipRecord {
  return calc({
    source: 'wfirma', externalList: '1/11/2026',
    zusEmerytalne: null, zusRentowe: null, zusChorobowe: null, zusZdrowotne: null,
    zusEmerytalneEmployer: null, zusRentoweEmployer: null, zusWypadkowe: null, zusFP: null, zusFGSP: null,
    zusEmployeeTotal: 685.5, zusEmployerTotal: 1024, ...o,
  });
}

const view = (r: PayslipRecord, inc = false, emp: Employer = EMPLOYER) => buildPayslipView(r, emp, { includeEmployerCost: inc, generatedAt: GEN });
const labels = (v: PayslipView) => v.body.map((l) => l.label);
const line = (lines: { label: string; value: string }[], label: string) => lines.find((l) => l.label === label);

describe('buildPayslipView', () => {
  it('calculated employment row lists ZUS components and health', () => {
    const v = view(calc());
    expect(v.title).toBe('Pasek wynagrodzeń');
    const order = ['Wynagrodzenie brutto', 'Składki ZUS pracownika', 'emerytalne', 'rentowe', 'chorobowe', 'Składka zdrowotna', 'Podstawa opodatkowania', 'Zaliczka na PIT', 'Do wypłaty'];
    const idx = order.map((l) => labels(v).indexOf(l));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(line(v.body, 'Do wypłaty')).toMatchObject({ bold: true, value: '3 626,19 zł' });
    expect(line(v.body, 'Składki ZUS pracownika')?.value).toBe(formatPln(488 + 75 + 122.5));
  });

  it('formats Polish amounts', () => {
    expect(formatPln(5000)).toBe('5 000,00 zł');
    expect(formatPln(new Prisma.Decimal('1234567.5'))).toBe('1 234 567,50 zł');
    expect(formatPln('-12.3')).toBe('-12,30 zł');
    expect(formatPln(null)).toBeNull();
  });

  it('bonuses and deductions are "w tym" lines under brutto', () => {
    const v = view(calc({ bonuses: 500, deductions: 100 }));
    const i = labels(v).indexOf('Wynagrodzenie brutto');
    expect(v.body[i + 1]).toMatchObject({ label: 'w tym premie', value: '500,00 zł', indent: true });
    expect(v.body[i + 2]).toMatchObject({ label: 'w tym obniżenie wynagrodzenia', value: '100,00 zł', indent: true });
    expect(labels(view(calc()))).not.toContain('w tym premie');
    expect(labels(view(calc()))).not.toContain('w tym obniżenie wynagrodzenia');
  });

  it('wfirma row prints totals only and brak w pliku for nulls', () => {
    const v = view(wf({ incomeTax: null, taxBase: null, zusEmployeeTotal: null }));
    expect(line(v.body, 'Składki ZUS pracownika (wg listy płac)')?.value).toBe('brak w pliku');
    expect(line(v.body, 'Zaliczka na PIT')?.value).toBe('brak w pliku');
    expect(line(v.body, 'Podstawa opodatkowania')?.value).toBe('brak w pliku');
    expect(labels(v)).not.toContain('emerytalne');
    expect(labels(v)).not.toContain('Składka zdrowotna');
    expect(v.body.some((l) => l.value === '0,00 zł')).toBe(false);
    expect(labels(view(wf({ deductions: 100 })))).not.toContain('w tym obniżenie wynagrodzenia');
  });

  it('calculated null prints a dash', () => {
    expect(line(view(calc({ taxBase: null })).body, 'Podstawa opodatkowania')?.value).toBe('—');
  });

  it('source header line', () => {
    expect(line(view(calc()).header, 'Źródło')?.value).toBe('Naliczenie w systemie');
    const h = view(wf({ externalList: '1/11/2026' })).header;
    expect(line(h, 'Źródło')?.value).toBe('Lista płac wFirma 1/11/2026');
    expect(line(h, 'Okres')?.value).toBe('11/2026');
    expect(line(h, 'Wygenerowano')?.value).toBe('14.12.2026 09:00');
    expect(line(h, 'Pracownik')?.value).toBe('Anna Testowa');
    expect(line(h, 'Umowa')?.value).toBe('Umowa o pracę');
  });

  it('titles per contract type', () => {
    expect(view(calc({ contract: { type: 'mandate_contract' } })).title).toBe('Rozliczenie umowy');
    expect(view(calc({ contract: { type: 'work_contract' } })).title).toBe('Rozliczenie umowy');
    expect(view(calc({ contract: { type: 'board_resolution' } })).title).toBe('Wynagrodzenie z tytułu uchwały');
    expect(view(calc({ contract: { type: 'dividend' } })).title).toBe('Dywidenda');
    expect(view(calc({ contract: null })).title).toBe('Pasek wynagrodzeń');
  });

  it('employer NIP printed formatted, omitted when null', () => {
    expect(line(view(calc()).header, 'NIP')?.value).toBe('526-025-02-74');
    expect(line(view(calc()).header, 'Pracodawca')?.value).toBe('Firma Testowa Sp. z o.o.');
    expect(line(view(calc(), false, { name: 'Firma', nip: null }).header, 'NIP')).toBeUndefined();
  });

  it('calculated payout shows the date', () => {
    expect(line(view(calc({ paidAt: new Date('2026-12-10T10:00:00Z') })).body, 'Wypłacono')?.value).toBe('10.12.2026');
    expect(line(view(calc()).body, 'Wypłata')?.value).toBe('nie wypłacono');
  });

  it('wfirma payout is a status without date', () => {
    const status = (r: PayslipRecord) => line(view(r).body, 'Wypłata')?.value;
    expect(status(wf({ paidAt: new Date(2026, 11, 10) }))).toBe('Wypłacono (wg listy płac)');
    expect(status(wf({ paidAmount: 3626.19, remainingAmount: 0 }))).toBe('Wypłacono (wg listy płac)');
    expect(status(wf({ paidAmount: 1000, remainingAmount: 2600 }))).toBe('Wypłacono częściowo: 1 000,00 zł, pozostało: 2 600,00 zł');
    expect(status(wf())).toBe('Nie wypłacono');
    const v = view(wf({ paidAt: new Date(2026, 11, 10) }));
    expect([...v.body, ...v.header.filter((l) => l.label !== 'Wygenerowano')].some((l) => /\d{2}\.\d{2}\.\d{4}/.test(l.value))).toBe(false);
  });

  it('employer cost only when included', () => {
    expect(view(calc()).employerCost).toBeNull();
    const c = view(calc(), true).employerCost!;
    expect(c.map((l) => l.label)).toEqual(['Koszt pracodawcy', 'ZUS pracodawcy', 'Łączny koszt']);
    expect(line(c, 'ZUS pracodawcy')?.value).toBe(formatPln(488 + 325 + 83.5 + 122.5 + 5));
    expect(line(c, 'Łączny koszt')?.value).toBe('6 024,00 zł');
    expect(line(view(wf({ zusEmployerTotal: null }), true).employerCost!, 'ZUS pracodawcy')?.value).toBe('brak w pliku');
  });

  it('no personal identifiers in the view', () => {
    const r = { ...calc(), pesel: '90010112345', bankAccount: 'PL61109010140000071219812874', employee: { firstName: 'Anna', lastName: 'Testowa', pesel: '90010112345', bankAccount: 'PL61109010140000071219812874' } } as unknown as PayslipRecord;
    const json = JSON.stringify(view(r, true));
    expect(json).not.toContain('90010112345');
    expect(json).not.toContain('PL61109010140000071219812874');
  });

  it('footer names the source', () => {
    expect(view(wf()).footer).toMatch(/^Dokument wygenerowany w eKsięgowy AI na podstawie .*listy płac wFirma/);
    expect(view(calc()).footer).toMatch(/^Dokument wygenerowany w eKsięgowy AI na podstawie .*naliczenia w systemie/);
  });

  it('dividend page uses dividend terms and no ZUS', () => {
    const v = view(calc({ contract: { type: 'dividend' }, zusEmerytalne: 0, zusRentowe: 0, zusChorobowe: 0, zusZdrowotne: 0, incomeTax: 950 }), true);
    expect(labels(v)).toEqual(expect.arrayContaining(['Kwota dywidendy brutto', 'Zryczałtowany podatek dochodowy (19%)', 'Do wypłaty']));
    expect(labels(v).some((l) => /ZUS|zdrowotna|emerytalne|Wynagrodzenie|Zaliczka/.test(l))).toBe(false);
    expect(line(v.header, 'Wspólnik')?.value).toBe('Anna Testowa');
    expect(line(v.header, 'Spółka')?.value).toBe('Firma Testowa Sp. z o.o.');
    expect(v.employerCost!.map((l) => l.label)).not.toContain('ZUS pracodawcy');
  });

  it('parties are named per contract type', () => {
    const parties = (type: PayslipRecord['contract'] extends infer C ? C extends { type: infer T } ? T : never : never) =>
      view(calc({ contract: { type } })).header.slice(0, 4).map((l) => l.label);
    expect(parties('employment')).toEqual(expect.arrayContaining(['Pracodawca', 'Pracownik']));
    expect(parties('mandate_contract')).toEqual(expect.arrayContaining(['Zleceniodawca', 'Zleceniobiorca']));
    expect(parties('work_contract')).toEqual(expect.arrayContaining(['Zamawiający', 'Wykonawca']));
    expect(parties('board_resolution')).toEqual(expect.arrayContaining(['Spółka', 'Członek zarządu']));
  });

  it('dates are Warsaw time and the generation time is printed', () => {
    const v = buildPayslipView(calc({ paidAt: new Date('2026-12-09T23:30:00Z') }), EMPLOYER, { includeEmployerCost: false, generatedAt: new Date('2026-12-13T23:30:00Z') });
    expect(line(v.header, 'Wygenerowano')?.value).toBe('14.12.2026 00:30');
    expect(line(v.body, 'Wypłacono')?.value).toBe('10.12.2026');
  });

  it('wfirma payment without a remaining column is still a payment', () => {
    expect(line(view(wf({ paidAmount: 1000, remainingAmount: null })).body, 'Wypłata')?.value).toBe('Wypłacono: 1 000,00 zł (wg listy płac)');
  });

  it('wfirma total cost that only repeats brutto is not in the file', () => {
    const c = view(wf({ zusEmployerTotal: null, totalEmployerCost: 5000, grossAmount: 5000 }), true).employerCost!;
    expect(line(c, 'Łączny koszt')?.value).toBe('brak w pliku');
    expect(line(view(wf({ zusEmployerTotal: 1024, totalEmployerCost: 6024 }), true).employerCost!, 'Łączny koszt')?.value).toBe('6 024,00 zł');
  });
});
