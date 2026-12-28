/** Android package of the Google Play app (Trusted Web Activity). */
export const PLAY_APP_PACKAGE = 'pl.eksiegowyai.twa';

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** Valid SHA-256 cert fingerprints from a comma-separated env value. */
export function parseFingerprints(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((f) => f.trim().toUpperCase())
    .filter((f) => FINGERPRINT.test(f));
}
