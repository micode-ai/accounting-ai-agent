import { matchByName, normalizeName, contractTypeFromLabel } from '../match';

const cards = [
  { id: 'a', firstName: 'Jan', lastName: 'Kowalski' },
  { id: 'b', firstName: 'Zofia', lastName: 'Wiśniewska' },
  { id: 'c', firstName: 'Anna', lastName: 'Nowak' },
  { id: 'd', firstName: 'Anna', lastName: 'Nowak-Kowalska' },
];

describe('matchByName', () => {
  it('matches "Kowalski Jan" to card Jan Kowalski', () => {
    expect(matchByName('Kowalski Jan', cards)).toEqual({ kind: 'one', employeeId: 'a' });
  });
  it('matches ignoring diacritics and case', () => {
    expect(matchByName('wisniewska ZOFIA', cards)).toEqual({ kind: 'one', employeeId: 'b' });
  });
  it('returns many for two cards with the same name', () => {
    const twins = [...cards, { id: 'e', firstName: 'Jan', lastName: 'Kowalski' }];
    expect(matchByName('Kowalski Jan', twins)).toEqual({ kind: 'many', employeeIds: ['a', 'e'] });
  });
  it('returns none when no card matches', () => {
    expect(matchByName('Lewandowski Piotr', cards)).toEqual({ kind: 'none' });
  });
  it('a two-part surname matches only the exact card', () => {
    expect(matchByName('Nowak-Kowalska Anna', cards)).toEqual({ kind: 'one', employeeId: 'd' });
    expect(matchByName('Nowak Anna', cards)).toEqual({ kind: 'one', employeeId: 'c' });
  });
  it('normalizeName treats word order as irrelevant', () => {
    expect(normalizeName('Jan  Kowalski')).toBe(normalizeName('Kowalski Jan'));
  });
});

describe('contractTypeFromLabel', () => {
  it('maps the five labels and returns null for kontrakt menedżerski', () => {
    expect(contractTypeFromLabel('umowa o pracę')).toBe('employment');
    expect(contractTypeFromLabel('Umowa zlecenie')).toBe('mandate_contract');
    expect(contractTypeFromLabel('umowa o dzieło')).toBe('work_contract');
    expect(contractTypeFromLabel('umowa organu zarządzającego')).toBe('board_resolution');
    expect(contractTypeFromLabel('dywidenda')).toBe('dividend');
    expect(contractTypeFromLabel('kontrakt menedżerski')).toBeNull();
    expect(contractTypeFromLabel('')).toBeNull();
  });
});
