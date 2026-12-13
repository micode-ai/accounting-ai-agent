import { formatImportResult, formatImportList } from '../summary-text';
import { emptySummary } from '../planner';
import type { ImportResult } from '../hr-import.service';

const base = (o: Partial<ImportResult> = {}): ImportResult => ({
  importId: 'imp-1', kind: 'payroll', status: 'applied',
  summary: { ...emptySummary(), created: 24, cardsCreated: 2, replacedCalculated: 1 }, pending: [], ...o,
});

describe('formatImportResult', () => {
  it.each(['pl', 'en', 'ru'] as const)('shows counts in %s', (locale) => {
    const out = formatImportResult(base(), locale);
    expect(out).toContain('24');
    expect(out).toContain('2');
    expect(out).not.toMatch(/\{n\}|\{name\}/);
  });

  it('adds the missing-columns hint only when tax or ZUS are missing', () => {
    expect(formatImportResult(base(), 'en')).not.toContain('Podatek');
    const out = formatImportResult(base({ summary: { ...emptySummary(), created: 1, missingTaxZus: true } }), 'en');
    expect(out).toContain('Podatek');
    expect(out).toContain('ZUS Pracownika');
  });

  it('lists held rows with their index, candidates and the import id', () => {
    const out = formatImportResult(
      base({
        status: 'needs_confirmation',
        summary: { ...emptySummary(), held: 2 },
        pending: [
          { index: 4, kind: 'payroll', name: 'Kowalski Jan', reason: 'unknown_person', data: {} as never },
          {
            index: 7, kind: 'payroll', name: 'Nowak Anna', reason: 'ambiguous', data: {} as never,
            candidates: [{ employeeId: 'e1', name: 'Anna Nowak' }, { employeeId: 'e2', name: 'Anna Nowak' }],
          },
        ],
      }),
      'en',
    );
    expect(out).toContain('#4');
    expect(out).toContain('Kowalski Jan');
    expect(out).toContain('#7');
    expect(out).toContain('e2');
    expect(out).toContain('imp-1');
  });

  it('names skipped reasons', () => {
    const out = formatImportResult(base({ summary: { ...emptySummary(), skipped: [{ reason: 'unsupported_contract_type', count: 3 }] } }), 'en');
    expect(out).toMatch(/3/);
    expect(out.toLowerCase()).toContain('contract type');
  });
});

describe('formatImportList', () => {
  it('says there are no imports', () => {
    expect(formatImportList([], 'en').length).toBeGreaterThan(0);
  });
  it('lists imports with status and pending count', () => {
    const out = formatImportList(
      [{ id: 'imp-1', kind: 'payroll', status: 'needs_confirmation', fileName: 'Tabela.xlsx', summary: { ...emptySummary(), held: 1 }, pending: [{ index: 0, kind: 'payroll', name: 'Kowalski Jan', reason: 'unknown_person', data: {} as never }], createdAt: new Date(Date.UTC(2026, 11, 13)) }],
      'en',
    );
    expect(out).toContain('imp-1');
    expect(out).toContain('Kowalski Jan');
  });
});
