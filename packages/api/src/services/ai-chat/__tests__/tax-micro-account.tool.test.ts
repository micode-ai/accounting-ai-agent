import { createGetTaxMicroAccountTool } from '../tools/tax-micro-account.tool';
import { getSystemPrompt } from '../constants';

describe('get_tax_micro_account tool', () => {
  it.each(['pl', 'en', 'ru'] as const)('returns the exact number and the generator link (%s)', async locale => {
    const out = await createGetTaxMicroAccountTool(locale).invoke({ identifierType: 'nip', identifier: 'PL 583-351-01-47' });
    expect(out).toContain('PL07 1010 0071 2222 5833 5101 4700');
    expect(out).toContain('https://www.podatki.gov.pl/generator-mikrorachunku-podatkowego');
  });

  it('gives no account number for an invalid NIP', async () => {
    const out = await createGetTaxMicroAccountTool('pl').invoke({ identifierType: 'nip', identifier: '5833510148' });
    expect(out).toContain('Nieprawidłowy NIP');
    expect(out).not.toMatch(/1010 ?0071/);
  });

  it('the system prompt forbids account numbers from memory and names the tool', () => {
    const prompt = getSystemPrompt('ru', undefined, undefined, new Date('2026-12-31T10:00:00Z'));
    expect(prompt).toContain('get_tax_micro_account');
    expect(prompt).toContain('Never write an account number from memory');
  });
});
