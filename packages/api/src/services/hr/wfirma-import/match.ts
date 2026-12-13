import type { PaymentType } from '@prisma/client';
import { normalizeHeader } from './parse';

/** Name key: no diacritics, lowercase, words sorted, so "Kowalski Jan" equals "Jan Kowalski". */
export function normalizeName(s: string): string {
  return normalizeHeader(s).split(' ').filter(Boolean).sort().join(' ');
}

export type MatchResult =
  | { kind: 'one'; employeeId: string }
  | { kind: 'none' }
  | { kind: 'many'; employeeIds: string[] };

/** Exact name-key match only: two or more matching cards are never guessed between. */
export function matchByName(
  name: string,
  cards: { id: string; firstName: string; lastName: string }[],
): MatchResult {
  const key = normalizeName(name);
  const ids = cards.filter((c) => normalizeName(`${c.firstName} ${c.lastName}`) === key).map((c) => c.id);
  if (ids.length === 1) return { kind: 'one', employeeId: ids[0] };
  if (ids.length === 0) return { kind: 'none' };
  return { kind: 'many', employeeIds: ids };
}

const CONTRACT_TYPES: Record<string, PaymentType> = {
  'umowa o prace': 'employment',
  'umowa zlecenie': 'mandate_contract',
  'umowa o dzielo': 'work_contract',
  'umowa organu zarzadzajacego': 'board_resolution',
  dywidenda: 'dividend',
};

/** wFirma "Rodzaj" label → our contract type; null for types we do not support (e.g. kontrakt menedżerski). */
export function contractTypeFromLabel(label: string): PaymentType | null {
  return CONTRACT_TYPES[normalizeHeader(label ?? '')] ?? null;
}
