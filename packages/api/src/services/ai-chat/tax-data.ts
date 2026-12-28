/**
 * Polish tax figures for the system prompt, one section per year. The prompt gets the current year and,
 * when known, the next one (questions about the coming year) and the previous one (annual returns and
 * corrections). Add a year here when its figures are published; until the current year is known the
 * latest known one is used and the model is told so.
 *
 * Sources for 2026/2027 (checked 2026-12-17): minimum wage 2027 Dz.U. 2026 poz. 1213; forecast average
 * wage 2027 M.P. 2026 poz. 1098; PIT/CIT/ryczałt amendment (druk 3293) vetoed 27 Nov 2026; Estonian CIT
 * and ryczałt changes (druk 3137) signed 27 Nov 2026; EUR/PLN NBP 1 Oct 2025 = 4.2586, 1 Oct 2026 = 4.3770.
 * Payroll figures live separately in services/hr/tax-config.ts.
 */

const TAX_DATA: Record<number, string> = {
  2026: `### VAT
- Rates 23% / 8% / 5% / 0%; subject exemption limit 240,000 PLN (from 2026, was 200,000)
- Small taxpayer (2 mln EUR at 4.2586): 8,517,000 PLN
- JPK_V7: by the 25th of the following month

### PIT
- Scale 12% up to 120,000 PLN, 32% above; kwota wolna 30,000 PLN (tax reduction 3,600 PLN)
- Liniowy 19%; IP Box 5%; solidarity levy 4% on income above 1,000,000 PLN
- Ryczałt for IT: 12% (programming), 8.5% (other IT services, see PKWiU)
- Advances by the 20th of the following month; annual return by 30 April of the next year

### CIT
- 19%; 9% for small taxpayers and in the first year (revenue limit 2 mln EUR)
- Estonian CIT: tax due on distribution, not on retained profit

### ZUS (JDG)
- Full base 5,652.00 PLN (60% of the forecast average wage 9,420 PLN); full social ZUS 1,926.76 PLN with chorobowe
- Preferential base 1,441.80 PLN (30% of the minimum wage)
- Annual 30x cap on pension and disability contributions: 282,600 PLN
- Due by the 20th of the following month (JDG); 15th for entities with a legal personality

### Health contribution (JDG)
- Skala 9%, liniowy 4.9% of income; minimum 432.54 PLN (9% of the minimum wage)
- Liniowy: annual deduction limit 14,100 PLN
- Ryczałt: 498.35 PLN (revenue up to 60,000), 830.58 PLN (up to 300,000), 1,495.04 PLN (above)

### Minimum wage
- 4,806 PLN monthly, 31.40 PLN hourly`,

  2027: `### VAT
- Rates 23% / 8% / 5% / 0%; subject exemption limit 240,000 PLN (unchanged; from 2027 intra-EU transfers of own goods count toward it)
- Small taxpayer (2 mln EUR at 4.3770): 8,754,000 PLN
- JPK_V7: by the 25th of the following month
- KSeF is mandatory for every taxpayer from 1 Jan 2027 (the 10,000 PLN/month exception ends). KSeF penalties are postponed to 1 Jan 2028 by an act signed on 16 Dec 2026 (its publication in Dziennik Ustaw was pending on 17 Dec 2026)

### PIT
- Unchanged: the amendment that would have changed the scale, the solidarity levy and the ryczałt limit was vetoed on 27 Nov 2026
- Scale 12% up to 120,000 PLN, 32% above; kwota wolna 30,000 PLN (tax reduction 3,600 PLN)
- Liniowy 19%; IP Box 5% (IP Box income above 1 mln PLN now counts toward the 4% solidarity levy base)
- Ryczałt for IT: 12% (programming), 8.5% (other IT services); new: 17% on licensing income from related parties (copyrighted works excluded)
- Ryczałt revenue limit 2 mln EUR = 8,754,000 PLN

### CIT
- 19%; 9% for small taxpayers (status for 2027 by 2026 revenue up to 8,754,000 PLN) and in the first year
- Estonian CIT from 2027: no switching in the middle of a year; the employment condition can also be met by salary spending
- No PIT/CIT cost sanction any more for payments to an account outside the white list or without split payment, for invoices issued from 1 Jan 2027 (act signed 15 Oct 2026); VAT joint liability stays, and cash payments above 15,000 PLN are still not a cost
- JPK_CIT / JPK for PIT books cover all remaining taxpayers for tax years starting after 31 Dec 2026

### ZUS (JDG)
- Full base 6,019.80 PLN (60% of the forecast average wage 10,033 PLN); full social ZUS 2,052.15 PLN with chorobowe, 1,904.66 PLN without
- Preferential base 1,485.00 PLN (30% of the minimum wage): 469.85 PLN with chorobowe
- Mały ZUS Plus: previous-year revenue up to 120,000 PLN, apply by 31 January
- Annual 30x cap on pension and disability contributions: 300,990 PLN

### Health contribution (JDG)
- Skala 9%, liniowy 4.9% of income; minimum 445.50 PLN from the February 2027 contribution (January still 432.54 PLN)
- Ryczałt: thresholds 60,000 / 300,000 PLN; 2027 amounts depend on the Q4 2026 average wage (GUS, late January 2027) and are not known yet
- Liniowy annual deduction limit for 2027: not confirmed yet

### Minimum wage
- 4,950 PLN monthly, 32.30 PLN hourly`,
};

const KNOWN_YEARS = Object.keys(TAX_DATA).map(Number).sort((a, b) => a - b);

/** The tax data section for a date (YYYY-MM-DD): the current year, then the next and the previous one when known. */
export function taxDataFragment(today: string): string {
  const year = Number(today.slice(0, 4));
  const lines = ['## Polish Tax Data'];

  if (TAX_DATA[year]) {
    lines.push(`Use the section of the year the question is about.`, '', `### ${year} (current year)`, demote(TAX_DATA[year]));
  } else {
    const latest = KNOWN_YEARS.filter(y => y < year).pop() ?? KNOWN_YEARS[KNOWN_YEARS.length - 1];
    lines.push(
      `Figures for ${year} are not loaded yet. The latest known are for ${latest}: say so whenever you rely on them.`,
      '',
      `### ${latest}`,
      demote(TAX_DATA[latest])
    );
    return lines.join('\n');
  }

  if (TAX_DATA[year + 1]) {
    lines.push('', `### ${year + 1} (next year, from 1 January)`, demote(TAX_DATA[year + 1]));
  }
  if (TAX_DATA[year - 1]) {
    lines.push('', `### ${year - 1} (previous year: annual returns, corrections)`, demote(TAX_DATA[year - 1]));
  }
  return lines.join('\n');
}

/** Year sections use ### for their topics; nest them one level under the year heading. */
function demote(section: string): string {
  return section.replace(/^### /gm, '#### ');
}
