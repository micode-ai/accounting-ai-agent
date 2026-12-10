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

  describe('fix round 1', () => {
    const m11 = { kind: 'month', year: 2026, month: 11 } as const;

    it('rule 3 respects a disagreeing OKR code', () => {
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'Urząd Skarbowy /OKR/26M10/')], none)).toEqual([]);
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'Urząd Skarbowy /OKR/26M11/')], none)).toHaveLength(1);
    });

    it('unparseable OKR code only yields suggested', () => {
      const citM = dl('cit-2026-12-20', 'cit', '2026-12-20', m11);
      const r = matchTaxPayments([citM], [ex('e1', '2026-12-19', 'CIT /OKR/26K03/')], none);
      expect(r).toHaveLength(1);
      expect(r[0].status).toBe('suggested');
      const r2 = matchTaxPayments([citM], [ex('e2', '2026-12-19', 'CIT /OKR/26M1/')], none);
      expect(r2[0].status).toBe('suggested');
    });

    it('bare US is case-sensitive and needs a micro-account marker', () => {
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'AMZN Mktp US')], none)).toEqual([]);
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'contact us')], none)).toEqual([]);
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', '/TI/1/ US')], none)).toHaveLength(1);
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', '/SFP/ US')], none)[0].status).toBe('suggested');
      expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', 'urząd skarbowy')], none)).toHaveLength(1);
    });

    it('rule 3 ties on date are deterministic by key', () => {
      const a = dl('a-2026-12-20', 'pit-4', '2026-12-20', m11);
      const b = dl('b-2026-12-20', 'vat-7', '2026-12-20', m11);
      const e = ex('e1', '2026-12-20', 'mikrorachunek');
      expect(matchTaxPayments([b, a], [e], none)[0].key).toBe(a.key);
      expect(matchTaxPayments([a, b], [e], none)[0].key).toBe(a.key);
    });

    it('declaration-only deadlines are never matched', () => {
      const pit4r = dl('pit-4r-2027-01-20', 'pit-4r', '2027-01-20', { kind: 'year', year: 2026 });
      const pit8 = dl('pit-8ar-2027-01-20', 'pit-8ar', '2027-01-20', { kind: 'year', year: 2026 });
      expect(matchTaxPayments([pit4r], [ex('e1', '2027-01-15', 'PIT-4R')], none)).toEqual([]);
      expect(matchTaxPayments([pit8], [ex('e1', '2027-01-15', 'PIT-8AR')], none)).toEqual([]);
      expect(matchTaxPayments([pit4r, pit8], [ex('e1', '2027-01-15', 'Urząd Skarbowy')], none)).toEqual([]);
      expect(matchTaxPayments([vatUe], [ex('e1', '2026-12-20', 'VAT-UE')], none)).toEqual([]);
      expect(matchTaxPayments([vatUe], [ex('e1', '2026-12-20', 'Urząd Skarbowy')], none)).toEqual([]);
    });

    it('accepts quarterly VAT symbols', () => {
      for (const t of ['VAT-7K', 'V7K', 'JPK V7K']) {
        expect(matchTaxPayments([vat7], [ex('e1', '2026-12-20', t)], none)[0]?.status).toBe('paid');
      }
    });
  });

  describe('monthly CIT vs CIT-8 (M5)', () => {
    const citM = dl('cit-2029-04-20', 'cit', '2029-04-20', { kind: 'month', year: 2029, month: 3 });
    const cit8 = dl('cit-8-2029-03-31', 'cit-8', '2029-04-03', { kind: 'year', year: 2028 });

    it('CIT-8 / CIT8 text never satisfies monthly CIT', () => {
      for (const t of ['CIT-8', 'CIT8', 'cit-8 za 2028', 'CIT-8 /OKR/29M03/']) {
        expect(matchTaxPayments([citM], [ex('e1', '2029-04-18', t)], none)).toEqual([]);
      }
    });

    it('plain CIT still satisfies monthly CIT, and CIT-8 still satisfies the annual one', () => {
      expect(matchTaxPayments([citM], [ex('e1', '2029-04-18', 'CIT za marzec')], none)[0]?.status).toBe('paid');
      expect(matchTaxPayments([cit8], [ex('e1', '2029-04-01', 'CIT8')], none)[0]?.status).toBe('paid');
    });
  });

  describe('closed deadlines and used expenses (C1)', () => {
    const m11 = { kind: 'month', year: 2026, month: 11 } as const;
    const m12 = { kind: 'month', year: 2026, month: 12 } as const;
    const zusDec = dl('zus-2026-12-15', 'zus', '2026-12-15', m11);
    const zusJan = dl('zus-2027-01-15', 'zus', '2027-01-15', m12);

    it('a closed deadline absorbs the payment nearest to it and produces no match', () => {
      const e = ex('e1', '2026-12-12', 'ZUS skladki');
      expect(matchTaxPayments([zusJan], [e], none, { closed: [zusDec] })).toEqual([]);
    });

    it('a payment nearer the open deadline still matches it', () => {
      const e = ex('e2', '2027-01-12', 'ZUS skladki');
      expect(matchTaxPayments([zusJan], [e], none, { closed: [zusDec] }).map((m) => m.key)).toEqual([zusJan.key]);
    });

    it('a closed deadline absorbs every payment nearest to it, not just one', () => {
      const a = ex('e1', '2026-12-12', 'ZUS skladki');
      const b = ex('e2', '2026-12-16', 'ZUS skladki');
      expect(matchTaxPayments([zusJan], [a, b], none, { closed: [zusDec] })).toEqual([]);
    });

    it('closed deadlines take part in the nearest tax-office choice', () => {
      const vatDec = dl('vat-7-2026-12-25', 'vat-7', '2026-12-28', m11);
      const vatJan = dl('vat-7-2027-01-25', 'vat-7', '2027-01-25', m12);
      const e = ex('e1', '2026-12-22', 'Urząd Skarbowy');
      expect(matchTaxPayments([vatJan], [e], none, { closed: [vatDec] })).toEqual([]);
    });

    it('expenses listed as used are never matched', () => {
      const e = ex('e1', '2027-01-12', 'ZUS skladki');
      expect(matchTaxPayments([zusJan], [e], none, { usedExpenses: new Set(['acc1:e1']) })).toEqual([]);
      expect(matchTaxPayments([zusJan], [e], none, { usedExpenses: new Set(['other:e1']) })).toHaveLength(1);
    });
  });
});
