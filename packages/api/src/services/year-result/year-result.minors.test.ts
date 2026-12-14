import { createYearResultSources, YearResultSourceDeps } from './year-result.sources';
import { YearResultService } from './year-result.service';
import { WFirmaError } from '../wfirma/errors';
import { formatYearResult } from '../ai-chat/tools/year-result.tool';

const U = 'user-1';
const zeroKsef = { salesGross: 0, salesCount: 0, purchasesGross: 0, purchasesCount: 0, otherCurrencies: [] };

function deps(wf: unknown, cache = { getCachedData: jest.fn().mockResolvedValue(null), cacheData: jest.fn() }) {
  const onWFirmaCall = jest.fn();
  const d = {
    statements: { getLatestInterim: jest.fn() }, credentials: { getWFirmaCredentials: jest.fn().mockResolvedValue({ companyId: '77' }) },
    wfirmaFor: jest.fn().mockResolvedValue(wf), cache, onWFirmaCall,
    prisma: {}, companyAccount: jest.fn(),
  } as unknown as YearResultSourceDeps;
  return { d, onWFirmaCall, cache };
}

describe('year result — full accounting (no KPiR)', () => {
  it('a wFirma "no KPiR" answer is no data, not an outage, and is remembered', async () => {
    const wf = { getTaxRegisters: jest.fn().mockRejectedValue(new WFirmaError('WFIRMA_API_ERROR', 'x', undefined, 500)) };
    const { d, cache } = deps(wf);
    await expect(createYearResultSources(d).kpir(U, 2026)).resolves.toEqual({ income: 0, expense: 0 });
    expect(cache.cacheData).toHaveBeenCalledWith(U, 'financial', 'kpir_none_77_2026', { none: true });
  });

  it('a remembered "no KPiR" costs no wFirma call', async () => {
    const wf = { getTaxRegisters: jest.fn() };
    const cache = { getCachedData: jest.fn().mockResolvedValue({ none: true }), cacheData: jest.fn() };
    const { d, onWFirmaCall } = deps(wf, cache);
    await expect(createYearResultSources(d).kpir(U, 2026)).resolves.toEqual({ income: 0, expense: 0 });
    expect(wf.getTaxRegisters).not.toHaveBeenCalled();
    expect(onWFirmaCall).not.toHaveBeenCalled();
  });

  it('a network failure is still an outage', async () => {
    const wf = { getTaxRegisters: jest.fn().mockRejectedValue(new Error('ECONNRESET')) };
    await expect(createYearResultSources(deps(wf).d).kpir(U, 2026)).rejects.toThrow('ECONNRESET');
  });
});

describe('year result — only a body ERROR is "no KPiR"', () => {
  it.each([404, 429, 402])('an HTTP %s from wFirma is an outage, never remembered', async (status) => {
    const wf = { getTaxRegisters: jest.fn().mockRejectedValue(new WFirmaError('WFIRMA_API_ERROR', 'x', undefined, status)) };
    const { d, cache } = deps(wf);
    await expect(createYearResultSources(d).kpir(U, 2026)).rejects.toThrow();
    expect(cache.cacheData).not.toHaveBeenCalled();
  });

  it('the remembered answer is per wFirma company: another company is asked again', async () => {
    const wf = { getTaxRegisters: jest.fn().mockResolvedValue({ sums: [], totalSums: [{ income: 5, expense: 1 }] }) };
    const cache = { getCachedData: jest.fn(async (_u: string, _t: string, k: string) => (k === 'kpir_none_77_2026' ? { none: true } : null)), cacheData: jest.fn() };
    const { d } = deps(wf, cache);
    (d.credentials.getWFirmaCredentials as jest.Mock).mockResolvedValue({ companyId: '88' });
    await expect(createYearResultSources(d).kpir(U, 2026)).resolves.toEqual({ income: 5, expense: 1 });
  });
});

describe('year result — AI Budget wording', () => {
  it('a failing company-account lookup is reported unavailable and falls back', async () => {
    const s = {
      interim: jest.fn().mockResolvedValue(null), wfirmaConnected: jest.fn().mockResolvedValue(false),
      kpir: jest.fn(), documents: jest.fn(),
      ksef: jest.fn().mockResolvedValue({ ...zeroKsef, salesGross: 100, salesCount: 1 }),
      companyExpenses: jest.fn().mockRejectedValue(new Error('down')),
    };
    const r = await new YearResultService(s as any).estimate(U, 2026);
    expect(r).toMatchObject({ level: 'own_data', bank: null });
    expect(r.unavailable).toContain('ai_budget');
    const out = formatYearResult(r, '');
    expect(out).not.toContain('AI Budget not connected');
  });

  it('no business account says connected-or-labelled, not just "not connected"', () => {
    const out = formatYearResult(
      { year: 2026, unavailable: [], level: 'own_data', bank: null, ksef: { ...zeroKsef, salesGross: 100, salesCount: 1 } } as any, '',
    );
    expect(out).toContain('Missing: business account expenses (no AI Budget business account: not connected, or no account labelled company)');
  });
});

describe('salary costs — full accounting (no KPiR)', () => {
  it('a wFirma "no KPiR" answer is 0 salaries, remembered, then costs no call', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createSalaryCostsSources } = require('./salary-costs.sources');
    const wf = { getTaxRegisters: jest.fn().mockRejectedValue(new WFirmaError('WFIRMA_API_ERROR', 'x', undefined, 500)) };
    const store = new Map<string, unknown>();
    const cache = {
      getCachedData: jest.fn(async (_u: string, _t: string, k: string) => store.get(k) ?? null),
      cacheData: jest.fn(async (_u: string, _t: string, k: string, v: unknown) => { store.set(k, v); }),
    };
    const onWFirmaCall = jest.fn();
    const s = createSalaryCostsSources({
      wfirmaFor: jest.fn().mockResolvedValue(wf), cache, onWFirmaCall,
      credentials: { getWFirmaCredentials: jest.fn().mockResolvedValue({ companyId: '77' }) },
    } as any);
    await expect(s.kpirSalaries(U, 2026)).resolves.toBe(0);
    await expect(s.kpirSalaries(U, 2026)).resolves.toBe(0);
    expect(wf.getTaxRegisters).toHaveBeenCalledTimes(1);
    expect(onWFirmaCall).toHaveBeenCalledTimes(1);
  });
});
