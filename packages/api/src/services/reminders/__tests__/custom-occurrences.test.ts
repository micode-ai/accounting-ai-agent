import { expandOccurrences } from '../custom-occurrences';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const fmt = (xs: Date[]) => xs.map((x) => x.toISOString().slice(0, 10));

describe('expandOccurrences', () => {
  it('returns a one-off date only inside the window', () => {
    const r = { id: 'a', date: d('2026-03-10'), repeat: 'none' as const };
    expect(fmt(expandOccurrences(r, d('2026-03-01'), d('2026-03-31')))).toEqual(['2026-03-10']);
    expect(expandOccurrences(r, d('2026-04-01'), d('2026-04-30'))).toEqual([]);
  });

  it('clamps monthly Jan 31 to Feb 28 / Feb 29', () => {
    const r = { id: 'a', date: d('2026-01-31'), repeat: 'monthly' as const };
    expect(fmt(expandOccurrences(r, d('2026-01-01'), d('2026-04-30')))).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30',
    ]);
    const leap = { id: 'a', date: d('2027-12-31'), repeat: 'monthly' as const };
    expect(fmt(expandOccurrences(leap, d('2028-02-01'), d('2028-02-29')))).toEqual(['2028-02-29']);
  });

  it('does not produce occurrences before the start date', () => {
    const r = { id: 'a', date: d('2026-05-15'), repeat: 'monthly' as const };
    expect(fmt(expandOccurrences(r, d('2026-03-01'), d('2026-06-30')))).toEqual(['2026-05-15', '2026-06-15']);
  });
});
