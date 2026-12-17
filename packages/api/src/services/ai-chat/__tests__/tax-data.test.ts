import { taxDataFragment } from '../tax-data';
import { getSystemPrompt } from '../constants';

describe('taxDataFragment', () => {
  it('gives the current year first and the previous year for annual returns', () => {
    const text = taxDataFragment('2027-01-05');
    const current = text.indexOf('### 2027 (current year)');
    const previous = text.indexOf('### 2026 (previous year');
    expect(current).toBeGreaterThan(-1);
    expect(previous).toBeGreaterThan(current);
    expect(text).toContain('4,950 PLN monthly');
    expect(text).toContain('4,806 PLN monthly');
  });

  it('falls back to the latest known year and says so', () => {
    const text = taxDataFragment('2029-03-01');
    expect(text).toContain('Figures for 2029 are not loaded yet');
    expect(text).toContain('### 2027');
    expect(text).not.toContain('### 2026');
  });

  it('shows the next year once its figures are known (December questions about January)', () => {
    const text = taxDataFragment('2026-12-17');
    expect(text.indexOf('### 2026 (current year)')).toBeLessThan(text.indexOf('### 2027 (next year, from 1 January)'));
  });

  it('nests the topics under the year heading', () => {
    expect(taxDataFragment('2026-06-01')).not.toMatch(/^### VAT/m);
  });
});

describe('system prompt tax data', () => {
  it('follows the date: 2026 data in 2026, 2027 data from 1 Jan 2027 in Warsaw', () => {
    expect(getSystemPrompt('pl', undefined, undefined, new Date('2026-12-31T12:00:00Z'))).toContain('### 2026 (current year)');
    expect(getSystemPrompt('pl', undefined, undefined, new Date('2026-12-31T23:30:00Z'))).toContain('### 2027 (current year)');
  });
});
