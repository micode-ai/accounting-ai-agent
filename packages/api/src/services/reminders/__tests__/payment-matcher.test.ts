import {
  parseOkrPeriod,
  matchTaxPayments,
  MatchableDeadline,
  MatchableExpense,
} from '../payment-matcher';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

const dl = (key: string, ruleKey: string, date: string, period: MatchableDeadline['period']): MatchableDeadline => ({
  key, ruleKey, date: d(date), period,
});

const ex = (externalId: string, date: string, text: string): MatchableExpense => ({
  accountId: 'acc1', externalId, amount: '100.00', currency: 'PLN', date: d(date), text,
});

const vat7 = dl('vat-7-2026-12-25', 'vat-7', '2026-12-28', { kind: 'month', year: 2026, month: 11 });
const vatUe = dl('vat-ue-2026-12-25', 'vat-ue', '2026-12-28', { kind: 'month', year: 2026, month: 11 });
const none = new Map<string, Set<string>>();

describe('parseOkrPeriod', () => {
  it('parses month codes', () => {
    expect(parseOkrPeriod('/TI/123/OKR/26M11/SFP/VAT-7/')).toEqual({ kind: 'month', year: 2026, month: 11 });
  });
  it('parses year codes', () => {
    expect(parseOkrPeriod('x /OKR/25R/ y')).toEqual({ kind: 'year', year: 2025 });
  });
  it('returns null without code', () => {
    expect(parseOkrPeriod('VAT-7 za listopad')).toBeNull();
  });
});

describe('matchTaxPayments', () => {
  it('marks VAT-7 paid when period code agrees', () => {
    const e = ex('e1', '2026-12-20', '/OKR/26M11/SFP/VAT-7/');
    const r = matchTaxPayments([vat7], [e], none);
    expect(r).toEqual([{ key: vat7.key, status: 'paid', expense: e }]);
  });

  it('blocks match when period code disagrees', () => {
    expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', '/OKR/26M10/SFP/VAT-7/')], none)).toEqual([]);
  });

  it('VAT-7 title does not match VAT-UE deadline', () => {
    const r = matchTaxPayments([vatUe, vat7], [ex('e1', '2026-12-20', 'VAT-7 listopad')], none);
    expect(r.map(m => m.key)).toEqual([vat7.key]);
  });

  it('ZUS transfer marks zus paid', () => {
    const zus = dl('zus-2026-12-15', 'zus', '2026-12-15', { kind: 'month', year: 2026, month: 11 });
    const r = matchTaxPayments([zus, vat7], [ex('e1', '2026-12-14', 'Zakład Ubezpieczeń Społecznych')], none);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ key: zus.key, status: 'paid' });
  });

  it('tax office transfer without symbol is suggested for the nearest non-ZUS deadline', () => {
    const zus = dl('zus-2026-12-15', 'zus', '2026-12-15', { kind: 'month', year: 2026, month: 11 });
    const pit4 = dl('pit-4-2026-12-20', 'pit-4', '2026-12-20', { kind: 'month', year: 2026, month: 11 });
    const r = matchTaxPayments([zus, vat7, pit4], [ex('e1', '2026-12-19', 'Przelew do Urząd Skarbowy')], none);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ key: pit4.key, status: 'suggested' });
  });

  it('rule 3 ties pick the earlier date', () => {
    const a = dl('a-2026-12-10', 'pit-4', '2026-12-10', { kind: 'month', year: 2026, month: 11 });
    const b = dl('b-2026-12-20', 'vat-7', '2026-12-20', { kind: 'month', year: 2026, month: 11 });
    const r = matchTaxPayments([b, a], [ex('e1', '2026-12-15', 'mikrorachunek')], none);
    expect(r[0].key).toBe(a.key);
  });

  it('ignores expenses outside the window', () => {
    expect(matchTaxPayments([vat7], [ex('e1', '2027-02-10', 'VAT-7')], none)).toEqual([]);
    expect(matchTaxPayments([vat7], [ex('e1', '2026-11-01', 'VAT-7')], none)).toEqual([]);
  });

  it('skips blocked pairs', () => {
    const blocked = new Map([[vat7.key, new Set(['e1'])]]);
    expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'VAT-7')], blocked)).toEqual([]);
  });

  it('uses an expense at most once, strongest rule first', () => {
    const pit4 = dl('pit-4-2026-12-20', 'pit-4', '2026-12-20', { kind: 'month', year: 2026, month: 11 });
    const e = ex('e1', '2026-12-19', 'PIT-4 oraz VAT-7');
    const r = matchTaxPayments([vat7, pit4], [e], none);
    expect(r).toHaveLength(1);
  });

  it('a deadline gets at most one match', () => {
    const r = matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'VAT-7'), ex('e2', '2026-12-27', 'VAT-7')], none);
    expect(r).toHaveLength(1);
    expect(r[0].expense.externalId).toBe('e2');
  });

  it('pit-11 is never matched', () => {
    const pit11 = dl('pit-11-2027-01-31', 'pit-11', '2027-01-31', { kind: 'year', year: 2026 });
    expect(matchTaxPayments([pit11], [ex('e1', '2027-01-20', 'PIT-11 Urząd Skarbowy')], none)).toEqual([]);
  });

  it('CIT-8 shifted to 2029-04-03 matches payment dated 2029-04-01 with year code', () => {
    const cit8 = dl('cit-8-2029-03-31', 'cit-8', '2029-04-03', { kind: 'year', year: 2028 });
    const r = matchTaxPayments([cit8], [ex('e1', '2029-04-01', 'CIT-8 /OKR/28R/')], none);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ key: cit8.key, status: 'paid' });
  });

  it('CIT-8 with year code matches only the annual deadline, not monthly CIT', () => {
    const cit8 = dl('cit-8-2029-03-31', 'cit-8', '2029-04-03', { kind: 'year', year: 2028 });
    const citM = dl('cit-2029-04-20', 'cit', '2029-04-20', { kind: 'month', year: 2029, month: 3 });
    const r = matchTaxPayments([citM, cit8], [ex('e1', '2029-04-01', 'CIT-8 /OKR/28R/')], none);
    expect(r.map(m => m.key)).toEqual([cit8.key]);
  });

  it('CIT symbol without period code matches the nearest same-group deadline', () => {
    const cit8 = dl('cit-8-2029-03-31', 'cit-8', '2029-04-03', { kind: 'year', year: 2028 });
    const citM = dl('cit-2029-04-20', 'cit', '2029-04-20', { kind: 'month', year: 2029, month: 3 });
    const r = matchTaxPayments([citM, cit8], [ex('e1', '2029-04-01', 'CIT-8')], none);
    expect(r.map(m => m.key)).toEqual([cit8.key]);
  });
});
