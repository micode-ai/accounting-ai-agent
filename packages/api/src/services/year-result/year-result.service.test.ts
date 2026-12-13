import { YearResultService, YearResultSources } from './year-result.service';

const U = 'user-1';
const Y = 2026;
const zeroKsef = { salesGross: 0, salesCount: 0, purchasesGross: 0, purchasesCount: 0, otherCurrencies: [] };

function sources(overrides: Partial<Record<keyof YearResultSources, jest.Mock>> = {}) {
  const s = {
    interim: jest.fn().mockResolvedValue(null),
    wfirmaConnected: jest.fn().mockResolvedValue(false),
    kpir: jest.fn().mockResolvedValue({ income: 0, expense: 0 }),
    documents: jest.fn().mockResolvedValue({ revenue: 0, expenses: 0 }),
    ksef: jest.fn().mockResolvedValue(zeroKsef),
    companyExpenses: jest.fn().mockResolvedValue(null),
    ...overrides,
  };
  return s;
}

describe('YearResultService.estimate', () => {
  it('uses the interim RZiS and never calls wFirma', async () => {
    const s = sources({ interim: jest.fn().mockResolvedValue({ netResult: 12000, revenue: 50000, periodTo: '2026-12-12' }) });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r).toMatchObject({ level: 'rzis', netResult: 12000, revenue: 50000, asOf: '2026-12-12', year: Y, unavailable: [] });
    expect(s.wfirmaConnected).not.toHaveBeenCalled();
    expect(s.kpir).not.toHaveBeenCalled();
    expect(s.documents).not.toHaveBeenCalled();
  });

  it('skips an interim RZiS without a net result', async () => {
    const s = sources({
      interim: jest.fn().mockResolvedValue({ netResult: null, revenue: null, periodTo: '2026-12-12' }),
      wfirmaConnected: jest.fn().mockResolvedValue(true),
      kpir: jest.fn().mockResolvedValue({ income: 100, expense: 40 }),
    });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r).toMatchObject({ level: 'kpir', income: 100, expense: 40, result: 60 });
  });

  it('falls through an all-zero KPiR to documents', async () => {
    const s = sources({
      wfirmaConnected: jest.fn().mockResolvedValue(true),
      documents: jest.fn().mockResolvedValue({ revenue: 1500, expenses: 300 }),
    });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r).toMatchObject({ level: 'documents', revenue: 1500, expenses: 300, result: 1200 });
  });

  it('uses own data when wFirma is not connected', async () => {
    const ksef = { salesGross: 1230, salesCount: 1, purchasesGross: 0, purchasesCount: 0, otherCurrencies: [] };
    const bank = { totalPln: 400, count: 3, otherCurrencies: [] };
    const s = sources({
      ksef: jest.fn().mockResolvedValue(ksef),
      companyExpenses: jest.fn().mockResolvedValue(bank),
    });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r).toMatchObject({ level: 'own_data', ksef, bank });
    expect(s.kpir).not.toHaveBeenCalled();
    expect(s.documents).not.toHaveBeenCalled();
  });

  it('own data with only one side', async () => {
    const bank = { totalPln: 400, count: 3, otherCurrencies: [] };
    const s = sources({ companyExpenses: jest.fn().mockResolvedValue(bank) });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r).toMatchObject({ level: 'own_data', ksef: null, bank });
  });

  it('returns none when nothing has data', async () => {
    const r = await new YearResultService(sources()).estimate(U, Y);
    expect(r).toEqual({ level: 'none', year: Y, unavailable: [] });
  });

  it('a failing level is reported and skipped', async () => {
    const s = sources({
      interim: jest.fn().mockRejectedValue(new Error('db down')),
      wfirmaConnected: jest.fn().mockResolvedValue(true),
      kpir: jest.fn().mockRejectedValue(new Error('wfirma 500')),
      documents: jest.fn().mockResolvedValue({ revenue: 10, expenses: 4 }),
    });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r).toMatchObject({ level: 'documents', result: 6, unavailable: ['rzis', 'kpir'] });
  });

  it("treats all-zero wFirma documents as no data", async () => {
    const s = sources({
      wfirmaConnected: jest.fn().mockResolvedValue(true),
      documents: jest.fn().mockResolvedValue({ revenue: 0, expenses: 0 }),
    });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r.level).toBe("none");
  });

  it("treats an empty company account as no data", async () => {
    const s = sources({ companyExpenses: jest.fn().mockResolvedValue({ totalPln: 0, count: 0, otherCurrencies: [] }) });
    const r = await new YearResultService(s).estimate(U, Y);
    expect(r.level).toBe("none");
  });
});
