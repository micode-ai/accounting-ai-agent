import { computeTaxMicroAccount, formatPolishIban, validatePesel } from '../tax-micro-account';

describe('computeTaxMicroAccount', () => {
  it('matches the Ministry of Finance generator for a NIP', () => {
    const account = computeTaxMicroAccount('nip', '5833510147');
    expect(account).toBe('07101000712222583351014700');
    expect(formatPolishIban(account!)).toBe('PL07 1010 0071 2222 5833 5101 4700');
  });

  it('uses type digit 1 and one padding zero for a PESEL, with valid IBAN check digits', () => {
    const account = computeTaxMicroAccount('pesel', '44051401359')!;
    expect(account.slice(2)).toBe('101000712221440514013590');
    expect(BigInt(`${account.slice(2)}2521${account.slice(0, 2)}`) % 97n).toBe(1n);
  });

  it('refuses an identifier with a wrong checksum, length or type', () => {
    expect(computeTaxMicroAccount('nip', '5833510148')).toBeNull();
    expect(computeTaxMicroAccount('nip', '44051401359')).toBeNull();
    expect(computeTaxMicroAccount('pesel', '5833510147')).toBeNull();
    expect(validatePesel('44051401358')).toBe(false);
  });
});
