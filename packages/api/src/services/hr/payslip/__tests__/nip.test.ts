import { formatNip, isValidNip, normalizeNip } from '../nip';

describe('NIP helpers', () => {
  it('validates the checksum', () => {
    expect(isValidNip('5260250274')).toBe(true);
    expect(isValidNip('5260250275')).toBe(false);
    expect(isValidNip('123')).toBe(false);
    expect(isValidNip('abcdefghij')).toBe(false);
  });

  it('normalizes and formats', () => {
    expect(normalizeNip(' 526-025-02-74 ')).toBe('5260250274');
    expect(formatNip('5260250274')).toBe('526-025-02-74');
  });
});
