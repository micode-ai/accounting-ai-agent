/**
 * Polish individual tax micro-account (mikrorachunek podatkowy) for PIT, CIT and VAT payments.
 * The number is fully determined by the NIP or PESEL, so it is computed here and never left to the model:
 *
 *   kk 10100071 222 X YYYYYYYYYYYY
 *
 * kk = IBAN check digits, 10100071 = NBP branch, 222 = constant, X = 1 (PESEL) or 2 (NIP),
 * then the identifier padded with zeros to 12 digits.
 */

import { validateNip } from './company-enrichment.service';

export type TaxIdentifierType = 'nip' | 'pesel';

const NBP_BRANCH = '10100071';
const MICRO_ACCOUNT_CONSTANT = '222';
const PESEL_WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];

/** 11 digits with a valid checksum. */
export function validatePesel(pesel: string): boolean {
  if (!/^\d{11}$/.test(pesel)) return false;
  const sum = PESEL_WEIGHTS.reduce((acc, w, i) => acc + w * Number(pesel[i]), 0);
  return (10 - (sum % 10)) % 10 === Number(pesel[10]);
}

/** Check digits of a Polish account number (ISO 13616: "PL00" moved to the end, 98 - mod 97). */
function ibanCheckDigits(bban: string): string {
  return String(98n - (BigInt(`${bban}252100`) % 97n)).padStart(2, '0');
}

/** The 26-digit micro-account number, or null when the identifier is not a valid NIP / PESEL. */
export function computeTaxMicroAccount(type: TaxIdentifierType, identifier: string): string | null {
  const valid = type === 'nip' ? validateNip(identifier) : validatePesel(identifier);
  if (!valid) return null;
  const bban = `${NBP_BRANCH}${MICRO_ACCOUNT_CONSTANT}${type === 'nip' ? '2' : '1'}${identifier.padEnd(12, '0')}`;
  return `${ibanCheckDigits(bban)}${bban}`;
}

/** "PL07 1010 0071 ..." as printed by the Ministry of Finance generator. */
export function formatPolishIban(account: string): string {
  return `PL${account}`.replace(/(.{4})(?=.)/g, '$1 ');
}
