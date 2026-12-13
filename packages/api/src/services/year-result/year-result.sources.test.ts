import { createYearResultSources, YearResultSourceDeps } from './year-result.sources';

const U = 'user-1';

function deps(overrides: Partial<YearResultSourceDeps> = {}): YearResultSourceDeps {
  return {
    statements: { getLatestInterim: jest.fn().mockResolvedValue(null) },
    credentials: { getWFirmaCredentials: jest.fn().mockResolvedValue(null) },
    wfirmaFor: jest.fn(),
    cache: { getCachedData: jest.fn().mockResolvedValue(null), cacheData: jest.fn().mockResolvedValue(undefined) },
    prisma: {
      kSeFInvoiceStatus: { findMany: jest.fn().mockResolvedValue([]) },
      aiBudgetExpense: { findMany: jest.fn().mockResolvedValue([]) },
    },
    companyAccount: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as YearResultSourceDeps;
}

describe('year result sources', () => {
  it('interim maps the stored statement metrics', async () => {
    const d = deps({
      statements: {
        getLatestInterim: jest.fn().mockResolvedValue({ periodTo: '2026-12-12', metrics: { netResult: 12000, revenue: 50000 } }),
      } as any,
    });
    await expect(createYearResultSources(d).interim(U, 2026)).resolves.toEqual({ netResult: 12000, revenue: 50000, periodTo: '2026-12-12' });
  });

  it('kpir sums income and expense over all monthly sums', async () => {
    const wf = { getTaxRegisters: jest.fn().mockResolvedValue({ entries: [], sums: [{ income: 100, expense: 30 }, { income: 50, expense: 20 }] }) };
    const onWFirmaCall = jest.fn().mockResolvedValue(undefined);
    const d = deps({ wfirmaFor: jest.fn().mockResolvedValue(wf), onWFirmaCall });
    await expect(createYearResultSources(d).kpir(U, 2026)).resolves.toEqual({ income: 150, expense: 50 });
    expect(wf.getTaxRegisters).toHaveBeenCalledWith({ year: 2026 });
    expect(onWFirmaCall).toHaveBeenCalledWith(U);
  });

  it('wfirmaConnected is false without user credentials', async () => {
    const d = deps();
    await expect(createYearResultSources(d).wfirmaConnected(U)).resolves.toBe(false);
    expect(d.wfirmaFor).not.toHaveBeenCalled();
  });

  it('wfirmaConnected is true with user credentials', async () => {
    const d = deps({ credentials: { getWFirmaCredentials: jest.fn().mockResolvedValue({ accessKey: 'a' }) } as any });
    await expect(createYearResultSources(d).wfirmaConnected(U)).resolves.toBe(true);
  });

  it('documents reuses the cached financial summary without calling wFirma', async () => {
    const d = deps({
      cache: { getCachedData: jest.fn().mockResolvedValue({ revenue: 1500, expenses: 300 }), cacheData: jest.fn() } as any,
    });
    await expect(createYearResultSources(d).documents(U, 2026)).resolves.toEqual({ revenue: 1500, expenses: 300 });
    expect(d.cache.getCachedData).toHaveBeenCalledWith(U, 'financial', 'financial_v2_2026');
    expect(d.wfirmaFor).not.toHaveBeenCalled();
  });

  it('documents fetches and caches on a miss', async () => {
    const data = { year: 2026, revenue: 10, expenses: 4, profit: 6, salesDocuments: 1, expenseDocuments: 1, skippedDocuments: 0 };
    const wf = { getFinancialData: jest.fn().mockResolvedValue(data) };
    const d = deps({ wfirmaFor: jest.fn().mockResolvedValue(wf) });
    await expect(createYearResultSources(d).documents(U, 2026)).resolves.toEqual({ revenue: 10, expenses: 4 });
    expect(d.cache.cacheData).toHaveBeenCalledWith(U, 'financial', 'financial_v2_2026', data);
  });

  it('ksef groups by direction for the year, excluding rejected/failed/pending', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { direction: 'sent', totalGross: '1230.00' },
      { direction: 'received', totalGross: '615.00' },
    ]);
    const d = deps({ prisma: { kSeFInvoiceStatus: { findMany }, aiBudgetExpense: { findMany: jest.fn() } } as any });
    await expect(createYearResultSources(d).ksef(U, 2026)).resolves.toEqual({
      salesGross: 1230, salesCount: 1, purchasesGross: 615, purchasesCount: 1, otherCurrencies: [],
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId: U,
        invoiceDate: { gte: new Date('2026-01-01T00:00:00Z'), lt: new Date('2027-01-01T00:00:00Z') },
        status: { in: ['sent', 'accepted', 'completed'] },
      },
    }));
  });

  it('company expenses sum PLN only and list other currencies', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { amount: '100.00', currency: 'PLN' },
      { amount: '50.50', currency: 'PLN' },
      { amount: '20.00', currency: 'EUR' },
    ]);
    const d = deps({
      companyAccount: jest.fn().mockResolvedValue({ id: 'acc-1' }),
      prisma: { kSeFInvoiceStatus: { findMany: jest.fn() }, aiBudgetExpense: { findMany } } as any,
    });
    await expect(createYearResultSources(d).companyExpenses(U, 2026)).resolves.toEqual({ totalPln: 150.5, count: 2, otherCurrencies: ['EUR'] });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        accountId: 'acc-1',
        date: { gte: new Date('2026-01-01T00:00:00Z'), lt: new Date('2027-01-01T00:00:00Z') },
        isDebt: false,
        isSplitReceivable: false,
      },
    }));
  });

  it('company expenses is null without a company account', async () => {
    await expect(createYearResultSources(deps()).companyExpenses(U, 2026)).resolves.toBeNull();
  });

  it("skips wFirma levels when the plan limit is reached", async () => {
    const wf = { getTaxRegisters: jest.fn(), getFinancialData: jest.fn() };
    const d = deps({ wfirmaFor: jest.fn().mockResolvedValue(wf), canCallWFirma: jest.fn().mockResolvedValue(false) });
    await expect(createYearResultSources(d).kpir(U, 2026)).rejects.toThrow(/limit/);
    await expect(createYearResultSources(d).documents(U, 2026)).rejects.toThrow(/limit/);
    expect(wf.getTaxRegisters).not.toHaveBeenCalled();
    expect(wf.getFinancialData).not.toHaveBeenCalled();
  });

  it("kpir prefers the last year-to-date total row", async () => {
    const wf = { getTaxRegisters: jest.fn().mockResolvedValue({
      entries: [], sums: [{ income: 1, expense: 1 }], totalSums: [{ income: 100, expense: 30 }, { income: 900, expense: 400 }],
    }) };
    const d = deps({ wfirmaFor: jest.fn().mockResolvedValue(wf) });
    await expect(createYearResultSources(d).kpir(U, 2026)).resolves.toEqual({ income: 900, expense: 400 });
  });

  it("ksef sums PLN only and lists other currencies", async () => {
    const findMany = jest.fn().mockResolvedValue([
      { direction: "sent", totalGross: "1000.00", currency: "PLN" },
      { direction: "sent", totalGross: "10000.00", currency: "EUR" },
      { direction: "received", totalGross: "200.00", currency: null },
    ]);
    const d = deps({ prisma: { kSeFInvoiceStatus: { findMany }, aiBudgetExpense: { findMany: jest.fn() } } as any });
    await expect(createYearResultSources(d).ksef(U, 2026)).resolves.toEqual({
      salesGross: 1000, salesCount: 1, purchasesGross: 200, purchasesCount: 1, otherCurrencies: ["EUR"],
    });
  });
});
