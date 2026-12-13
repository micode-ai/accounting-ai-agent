import { getTaxConfig, TAX_CONFIG_2026, TAX_CONFIG_2027 } from '../tax-config';

describe('getTaxConfig', () => {
  it('returns the 2026 configuration for 2026', () => {
    expect(getTaxConfig(2026)).toBe(TAX_CONFIG_2026);
  });

  it('returns the 2027 configuration for 2027', () => {
    expect(getTaxConfig(2027)).toBe(TAX_CONFIG_2027);
  });

  it('2027 raises only the annual ZUS cap to 300 990 PLN; PIT and rates stay', () => {
    expect(TAX_CONFIG_2027.year).toBe(2027);
    expect(TAX_CONFIG_2027.zusAnnualLimit).toBe(300_990);
    expect({ ...TAX_CONFIG_2027, year: 2026, zusAnnualLimit: TAX_CONFIG_2026.zusAnnualLimit }).toEqual(TAX_CONFIG_2026);
  });

  it('a year after the latest known one falls back to the latest', () => {
    expect(getTaxConfig(2030)).toBe(TAX_CONFIG_2027);
  });

  it('a year before the earliest known one falls back to the earliest', () => {
    expect(getTaxConfig(2020)).toBe(TAX_CONFIG_2026);
  });
});
