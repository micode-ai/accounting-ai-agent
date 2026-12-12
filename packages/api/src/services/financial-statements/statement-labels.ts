/**
 * Polish labels for line codes of the micro-entity statement (zalacznik 4 do ustawy o rachunkowosci).
 * Unknown codes fall back to the code itself via {@link labelFor}.
 */
export const MIKRO_LABELS: Record<string, string> = {
  Aktywa: 'Aktywa razem',
  Aktywa_A: 'A. Aktywa trwałe',
  Aktywa_B: 'B. Aktywa obrotowe',
  Aktywa_B_1: '1. Zapasy',
  Aktywa_B_2: '2. Należności krótkoterminowe',
  Aktywa_C: 'C. Należne wpłaty na kapitał (fundusz) podstawowy',
  Aktywa_D: 'D. Udziały (akcje) własne',
  Pasywa: 'Pasywa razem',
  Pasywa_A: 'A. Kapitał (fundusz) własny',
  Pasywa_A_1: '1. Kapitał (fundusz) podstawowy',
  Pasywa_B: 'B. Zobowiązania i rezerwy na zobowiązania',
  A: 'A. Przychody podstawowej działalności operacyjnej',
  B: 'B. Koszty działalności operacyjnej',
  C: 'C. Pozostałe przychody operacyjne',
  D: 'D. Pozostałe koszty operacyjne',
  E: 'E. Podatek dochodowy',
  F: 'F. Zysk/strata netto',
};

export function labelFor(code: string): string {
  return MIKRO_LABELS[code] ?? code;
}
