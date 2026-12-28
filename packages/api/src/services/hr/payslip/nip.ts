/** Polish NIP (tax id) helpers: stored as 10 digits, printed as 123-456-78-90. */

const WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7];

/** Strips spaces and dashes (and a "PL" prefix) so "526-025-02-74" becomes "5260250274". */
export function normalizeNip(input: string): string {
  return input.trim().replace(/^PL/i, '').replace(/[\s-]/g, '');
}

/** 10 digits with a valid checksum (weighted sum mod 11 equals the last digit; 10 is never valid). */
export function isValidNip(nip: string): boolean {
  if (!/^\d{10}$/.test(nip)) return false;
  const sum = WEIGHTS.reduce((s, w, i) => s + w * Number(nip[i]), 0);
  const check = sum % 11;
  return check !== 10 && check === Number(nip[9]);
}

export function formatNip(nip: string): string {
  return `${nip.slice(0, 3)}-${nip.slice(3, 6)}-${nip.slice(6, 8)}-${nip.slice(8, 10)}`;
}
