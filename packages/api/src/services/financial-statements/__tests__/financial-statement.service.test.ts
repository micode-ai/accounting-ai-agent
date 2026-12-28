jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import fs from 'fs';
import path from 'path';
import { FinancialStatementService, StatementAccessError } from '../financial-statement.service';
import { buildInterimXlsx } from './xlsx-fixture';

const fx = (n: string) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const xml2025 = fx('mikro-2025-new.xml');
const xml2024 = fx('mikro-2024-old.xml');

const row = (o: any) => ({
  periodFrom: new Date('2025-01-01T00:00:00.000Z'),
  periodTo: new Date('2025-12-31T00:00:00.000Z'),
  fiscalYear: 2025,
  variant: 'mikro',
  ...o,
});

const KEY = 'scopeType_scopeId_nipKey_periodFrom_periodTo';

function setup(opts: { user?: any; existing?: any; prior?: any; next?: any; nip?: string | null; now?: Date } = {}) {
  const fs_ = {
    findUnique: jest.fn().mockResolvedValue(opts.existing ?? null),
    findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
      if (where.periodTo) return opts.prior ?? null;
      if (where.periodFrom) return opts.next ?? null;
      return null;
    }),
    create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'new-id', ...data })),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    update: jest.fn().mockResolvedValue({}),
    findMany: jest.fn().mockResolvedValue([]),
    delete: jest.fn().mockResolvedValue({}),
  };
  const prisma: any = {
    financialStatement: fs_,
    user: {
      findUnique: jest.fn().mockResolvedValue(
        opts.user ?? { organizationId: 'org-1', orgMembershipStatus: 'active', orgRole: 'member' }
      ),
    },
  };
  const getCompanyNip = jest.fn().mockResolvedValue(opts.nip ?? null);
  const now = () => opts.now ?? new Date('2026-12-12T12:00:00.000Z');
  return { svc: new FinancialStatementService({ prisma, getCompanyNip, now }), fs_, prisma, getCompanyNip };
}

describe('FinancialStatementService', () => {
  it('upload stores under org scope with nipKey and metrics', async () => {
    const { svc, fs_ } = setup();
    const res = await svc.upload('u1', xml2025, 'a.xml');
    const arg = { where: { [KEY]: fs_.findUnique.mock.calls[0][0].where[KEY] }, create: fs_.create.mock.calls[0][0].data };
    expect(arg.where[KEY]).toEqual({
      scopeType: 'organization',
      scopeId: 'org-1',
      nipKey: '1234563218',
      periodFrom: new Date('2025-01-01T00:00:00.000Z'),
      periodTo: new Date('2025-12-31T00:00:00.000Z'),
    });
    expect(arg.create.fiscalYear).toBe(2025);
    expect(arg.create.netResult).toBe(-1831.57);
    expect(arg.create.uploadedById).toBe('u1');
    expect(res.replaced).toBe(false);
    expect(res.metrics.netResult).toBe(-1831.57);
  });

  it('re-upload by uploader replaces', async () => {
    const { svc } = setup({ existing: row({ id: 'x', uploadedById: 'u1' }) });
    expect((await svc.upload('u1', xml2025, null)).replaced).toBe(true);
  });

  it('replace by non-uploader member is rejected', async () => {
    const { svc, fs_ } = setup({ existing: row({ id: 'x', uploadedById: 'admin' }) });
    await expect(svc.upload('u1', xml2025, null)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(svc.upload('u1', xml2025, null)).rejects.toBeInstanceOf(StatementAccessError);
    expect(fs_.create).not.toHaveBeenCalled();
    expect(fs_.updateMany).not.toHaveBeenCalled();
  });

  it('replace by org admin allowed', async () => {
    const { svc, fs_ } = setup({
      user: { organizationId: 'org-1', orgMembershipStatus: 'active', orgRole: 'admin' },
      existing: row({ id: 'x', uploadedById: 'other' }),
    });
    const res = await svc.upload('boss', xml2025, null);
    expect(res.replaced).toBe(true);
    expect(fs_.updateMany).toHaveBeenCalled();
    const call = fs_.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'x' });
    expect(call.data).not.toHaveProperty('uploadedById');
  });

  it('nip_mismatch warning when wFirma NIP differs; none when null', async () => {
    const a = setup({ nip: '9999999999' });
    const r1 = await a.svc.upload('u1', xml2025, null);
    expect(r1.warnings.map(w => w.code)).toContain('nip_mismatch');
    const b = setup({ nip: null });
    const r2 = await b.svc.upload('u1', xml2025, null);
    expect(r2.warnings.map(w => w.code)).not.toContain('nip_mismatch');
  });

  it('prior_year_mismatch detected when newer year uploaded second', async () => {
    const prior = { netResult: 12114.3, equity: 17114.3, revenue: 119433.5, totalAssets: 23475.93 };
    const { svc, fs_ } = setup({ prior });
    const res = await svc.upload('u1', xml2025, null);
    const w = res.warnings.filter(x => x.code === 'prior_year_mismatch');
    expect(w).toContainEqual({ code: 'prior_year_mismatch', details: { field: 'netResult', stored: 12114.3, reported: 11188.46 } });
    expect(w).toContainEqual({ code: 'prior_year_mismatch', details: { field: 'equity', stored: 17114.3, reported: 16188.46 } });
    expect(fs_.findFirst.mock.calls[0][0].where).toMatchObject({
      scopeType: 'organization',
      nipKey: '1234563218',
      periodTo: new Date('2024-12-31T00:00:00.000Z'),
    });
    expect(fs_.create.mock.calls[0][0].data.parsed.warnings).toContain('prior_year_mismatch');
  });

  it('prior_year_mismatch detected when older year uploaded second', async () => {
    const next = { id: 'n1', parsed: { previousYearMetrics: { netResult: 11188.46, equity: 16188.46, revenue: 119433.5, totalAssets: 22550.09 } } };
    const { svc, fs_ } = setup({ next });
    const res = await svc.upload('u1', xml2024, null);
    const w = res.warnings.filter(x => x.code === 'prior_year_mismatch');
    expect(w).toContainEqual({ code: 'prior_year_mismatch', details: { field: 'netResult', stored: 12114.3, reported: 11188.46 } });
    expect(w).toContainEqual({ code: 'prior_year_mismatch', details: { field: 'equity', stored: 17114.3, reported: 16188.46 } });
    expect(fs_.findFirst.mock.calls.some(c => c[0].where.periodFrom?.getTime() === Date.UTC(2025, 0, 1))).toBe(true);
    // the stored newer row gets the same warnings appended
    const upd = fs_.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 'n1' });
    expect(upd.data.parsed.warningDetails).toContainEqual({
      code: 'prior_year_mismatch',
      details: { field: 'netResult', stored: 12114.3, reported: 11188.46 },
    });
  });

  it('no prior_year_mismatch when figures agree', async () => {
    const prior = { netResult: 11188.46, equity: 16188.46, revenue: 119433.5, totalAssets: 22550.09 };
    const { svc } = setup({ prior });
    const res = await svc.upload('u1', xml2025, null);
    expect(res.warnings.map(w => w.code)).not.toContain('prior_year_mismatch');
  });

  it('getByYear returns only own scope', async () => {
    const { svc, fs_ } = setup();
    await svc.getByYear('u1', 2025, '123-456-32-18');
    expect(fs_.findMany.mock.calls[0][0].where).toEqual({
      scopeType: 'organization',
      scopeId: 'org-1',
      fiscalYear: 2025,
      kind: 'annual',
      nipKey: '1234563218',
    });
  });

  it('delete by non-uploader member -> not_allowed; unknown / other scope -> not_found', async () => {
    const a = setup({ existing: { id: 'x', scopeType: 'organization', scopeId: 'org-1', uploadedById: 'admin' } });
    await expect(a.svc.delete('u1', 'x')).rejects.toMatchObject({ code: 'not_allowed' });
    expect(a.fs_.delete).not.toHaveBeenCalled();

    const b = setup();
    await expect(b.svc.delete('u1', 'nope')).rejects.toMatchObject({ code: 'not_found' });

    const c = setup({ existing: { id: 'x', scopeType: 'organization', scopeId: 'other-org', uploadedById: 'u1' } });
    await expect(c.svc.delete('u1', 'x')).rejects.toMatchObject({ code: 'not_found' });

    const d = setup({ existing: { id: 'x', scopeType: 'organization', scopeId: 'org-1', uploadedById: 'u1' } });
    await d.svc.delete('u1', 'x');
    expect(d.fs_.delete).toHaveBeenCalledWith({ where: { id: 'x' } });
  });

  it('owner replace uses an ownership-guarded updateMany; non-admin filter includes uploadedById', async () => {
    const { svc, fs_ } = setup({ existing: row({ id: 'x', uploadedById: 'u1' }) });
    await svc.upload('u1', xml2025, null);
    expect(fs_.updateMany.mock.calls[0][0].where).toEqual({ id: 'x', uploadedById: 'u1' });
    expect(fs_.create).not.toHaveBeenCalled();
  });

  it('updateMany count 0 (lost race) -> not_allowed', async () => {
    const { svc, fs_ } = setup({ existing: row({ id: 'x', uploadedById: 'u1' }) });
    fs_.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.upload('u1', xml2025, null)).rejects.toMatchObject({ code: 'not_allowed' });
    expect(fs_.create).not.toHaveBeenCalled();
    expect(fs_.update).not.toHaveBeenCalled();
  });

  it('P2002 on create by a non-owner -> not_allowed, no overwrite', async () => {
    const { svc, fs_ } = setup();
    fs_.create.mockRejectedValue({ code: 'P2002' });
    fs_.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row({ id: 'w', uploadedById: 'someone' }));
    await expect(svc.upload('u1', xml2025, null)).rejects.toMatchObject({ code: 'not_allowed' });
    expect(fs_.updateMany).not.toHaveBeenCalled();
  });

  it('P2002 on create by the owner falls back to replace', async () => {
    const { svc, fs_ } = setup();
    fs_.create.mockRejectedValue({ code: 'P2002' });
    fs_.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row({ id: 'w', uploadedById: 'u1' }));
    const res = await svc.upload('u1', xml2025, null);
    expect(res.replaced).toBe(true);
    expect(fs_.updateMany).toHaveBeenCalled();
  });

  it('list returns stored warnings with details', async () => {
    const { svc, fs_ } = setup();
    const w = { code: 'prior_year_mismatch', details: { field: 'netResult', stored: 1, reported: 2 } };
    fs_.findMany.mockResolvedValue([
      {
        id: 'r1', periodFrom: new Date('2025-01-01'), periodTo: new Date('2025-12-31'), fiscalYear: 2025,
        variant: 'mikro', parsed: { warnings: ['prior_year_mismatch'], warningDetails: [w] },
      },
    ]);
    const res = await svc.list('u1');
    expect(res[0].warnings).toEqual([w]);
  });

  it('getById returns own-scope row with parsed; other scope / missing -> not_found', async () => {
    const { svc, fs_ } = setup();
    const r = row({ id: 'r1', scopeType: 'organization', scopeId: 'org-1', parsed: { warnings: [] } });
    fs_.findUnique.mockResolvedValueOnce(r);
    const res = await svc.getById('u1', 'r1');
    expect(res.id).toBe('r1');
    expect(res.parsed).toEqual({ warnings: [] });
    fs_.findUnique.mockResolvedValueOnce({ ...r, scopeId: 'org-2' });
    await expect(svc.getById('u1', 'r1')).rejects.toMatchObject({ code: 'not_found' });
    fs_.findUnique.mockResolvedValueOnce(null);
    await expect(svc.getById('u1', 'zz')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('no read path loads rawXml', async () => {
    const stored = row({ id: 'x', scopeType: 'organization', scopeId: 'org-1', uploadedById: 'u1', parsed: {} });
    const { svc, fs_ } = setup({ existing: stored });
    await svc.list('u1');
    await svc.getByYear('u1', 2025);
    await svc.compare('u1', [2024, 2025]);
    await svc.getById('u1', 'x').catch(() => undefined);
    await svc.delete('u1', 'x');
    await svc.upload('u1', xml2025, null);
    const calls = [...fs_.findMany.mock.calls, ...fs_.findUnique.mock.calls, ...fs_.findFirst.mock.calls];
    expect(calls.length).toBeGreaterThanOrEqual(7);
    for (const [arg] of calls) {
      expect(arg.select).toBeDefined();
      expect(arg.select.rawXml).toBeUndefined();
      expect(arg.select.parsed).toBe(true);
    }
    expect(fs_.findMany.mock.calls[0][0].select).toMatchObject({ id: true, netResult: true });
  });

  it('a failed warning append does not fail the upload', async () => {
    const next = { id: 'n1', parsed: { previousYearMetrics: { netResult: 11188.46, equity: 16188.46, revenue: 119433.5, totalAssets: 22550.09 } } };
    const { svc, fs_ } = setup({ next });
    fs_.update.mockRejectedValue(new Error('db down'));
    const res = await svc.upload('u1', xml2024, null);
    expect(fs_.update).toHaveBeenCalled();
    expect(res.id).toBe('new-id');
    expect(res.warnings.map(w => w.code)).toContain('prior_year_mismatch');
  });
  describe('interim (XLSX) statements', () => {
    const interimRow = (o: any) => ({
      id: 'i1',
      kind: 'interim',
      periodFrom: new Date('2026-01-01T00:00:00.000Z'),
      periodTo: new Date('2026-12-12T00:00:00.000Z'),
      fiscalYear: 2026,
      variant: 'mikro',
      parsed: { warnings: [] },
      ...o,
    });

    it('uploadInterim stores kind interim with company NIP', async () => {
      const { svc, fs_ } = setup({ nip: '1234563218' });
      const res = await svc.uploadInterim('u1', await buildInterimXlsx(), 'rzis.xlsx');
      const data = fs_.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        kind: 'interim',
        nipKey: '1234563218',
        nip: '1234563218',
        rawXml: null,
        revenue: 100000,
        netResult: 18800,
        totalAssets: null,
        fiscalYear: 2026,
        scopeType: 'organization',
        scopeId: 'org-1',
        periodFrom: new Date('2026-01-01T00:00:00.000Z'),
        periodTo: new Date('2026-12-12T00:00:00.000Z'),
        uploadedById: 'u1',
        fileName: 'rzis.xlsx',
      });
      expect(Buffer.isBuffer(data.rawFile)).toBe(true);
      expect(res.kind).toBe('interim');
      expect(res.replaced).toBe(false);
      expect(res.metrics.netResult).toBe(18800);
      const lookup = fs_.findMany.mock.calls[0][0];
      expect(lookup.where).toEqual({
        scopeType: 'organization',
        scopeId: 'org-1',
        kind: 'interim',
        periodFrom: new Date('2026-01-01T00:00:00.000Z'),
        periodTo: new Date('2026-12-12T00:00:00.000Z'),
        nipKey: { in: ['1234563218', ''] },
      });
    });

    it('uploadInterim without company NIP uses empty nipKey', async () => {
      const { svc, fs_ } = setup({ nip: null });
      await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      const data = fs_.create.mock.calls[0][0].data;
      expect(data.nipKey).toBe('');
      expect(data.nip).toBeNull();
      expect(fs_.findMany.mock.calls[0][0].where).not.toHaveProperty('nipKey');
    });

    it('uploadInterim replaces a same-period row stored with empty nipKey once the NIP is known', async () => {
      const { svc, fs_ } = setup({ nip: '1234563218' });
      fs_.findMany.mockResolvedValueOnce([interimRow({ nipKey: '', nip: null, uploadedById: 'u1' })]);
      const res = await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(fs_.create).not.toHaveBeenCalled();
      const call = fs_.updateMany.mock.calls[0][0];
      expect(call.where).toEqual({ id: 'i1', uploadedById: 'u1' });
      expect(call.data).toMatchObject({ kind: 'interim', nipKey: '1234563218', nip: '1234563218' });
      expect(res.replaced).toBe(true);
    });

    it('uploadInterim prefers the row with the known NIP over the empty-nipKey one', async () => {
      const { svc, fs_ } = setup({ nip: '1234563218' });
      fs_.findMany.mockResolvedValueOnce([
        interimRow({ id: 'empty', nipKey: '', uploadedById: 'u1' }),
        interimRow({ id: 'exact', nipKey: '1234563218', uploadedById: 'u1' }),
      ]);
      await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(fs_.updateMany.mock.calls[0][0].where.id).toBe('exact');
    });

    it('uploadInterim without company NIP replaces the single same-period row of any nipKey, keeping its NIP', async () => {
      const { svc, fs_ } = setup({ nip: null });
      fs_.findMany.mockResolvedValueOnce([interimRow({ id: 'known', nipKey: '1234563218', nip: '1234563218', uploadedById: 'u1' })]);
      const res = await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(fs_.findMany.mock.calls[0][0].where).not.toHaveProperty('nipKey');
      expect(fs_.create).not.toHaveBeenCalled();
      const call = fs_.updateMany.mock.calls[0][0];
      expect(call.where.id).toBe('known');
      expect(call.data).toMatchObject({ nipKey: '1234563218', nip: '1234563218' });
      expect(res.replaced).toBe(true);
    });

    it('uploadInterim without company NIP and several same-period rows uses only the empty-nipKey one', async () => {
      const a = setup({ nip: null });
      a.fs_.findMany.mockResolvedValueOnce([
        interimRow({ id: 'x', nipKey: '1111111111', uploadedById: 'u1' }),
        interimRow({ id: 'y', nipKey: '2222222222', uploadedById: 'u1' }),
      ]);
      await a.svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(a.fs_.updateMany).not.toHaveBeenCalled();
      expect(a.fs_.create.mock.calls[0][0].data.nipKey).toBe('');

      const b = setup({ nip: null });
      b.fs_.findMany.mockResolvedValueOnce([
        interimRow({ id: 'x', nipKey: '1111111111', uploadedById: 'u1' }),
        interimRow({ id: 'e', nipKey: '', uploadedById: 'u1' }),
      ]);
      await b.svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(b.fs_.updateMany.mock.calls[0][0].where.id).toBe('e');
    });

    it('uploadInterim accepts a period ending today (Warsaw) and rejects tomorrow', async () => {
      // 23:30 UTC on 11 Dec is already 12 Dec in Warsaw.
      const now = new Date('2026-12-11T23:30:00.000Z');
      const ok = setup({ now });
      await expect(ok.svc.uploadInterim('u1', await buildInterimXlsx({ current: ['2026-01-01', '2026-12-12'] }), null)).resolves.toMatchObject({ kind: 'interim' });
      const bad = setup({ now });
      await expect(bad.svc.uploadInterim('u1', await buildInterimXlsx({ current: ['2026-01-01', '2026-12-13'] }), null)).rejects.toMatchObject({
        name: 'StatementParseError',
        code: 'period_in_future',
      });
      expect(bad.fs_.create).not.toHaveBeenCalled();
      expect(bad.fs_.updateMany).not.toHaveBeenCalled();
    });

    it('uploadInterim enforces uploader-or-admin on replace', async () => {
      const { svc, fs_ } = setup({ nip: '1234563218' });
      fs_.findMany.mockResolvedValue([interimRow({ nipKey: '1234563218', uploadedById: 'other' })]);
      await expect(svc.uploadInterim('u1', await buildInterimXlsx(), null)).rejects.toMatchObject({ code: 'not_allowed' });
      expect(fs_.create).not.toHaveBeenCalled();
      expect(fs_.updateMany).not.toHaveBeenCalled();
    });

    it('uploadInterim P2002 on create falls back to an owner replace', async () => {
      const { svc, fs_ } = setup({ nip: '1234563218' });
      fs_.create.mockRejectedValue({ code: 'P2002' });
      fs_.findUnique.mockResolvedValueOnce(interimRow({ id: 'w', nipKey: '1234563218', uploadedById: 'u1' }));
      const res = await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(res.replaced).toBe(true);
      expect(fs_.updateMany.mock.calls[0][0].where).toEqual({ id: 'w', uploadedById: 'u1' });
    });

    it('uploadInterim never overwrites an annual row that shares the unique key', async () => {
      const { svc, fs_ } = setup({ nip: '1234563218' });
      fs_.create.mockRejectedValue({ code: 'P2002' });
      fs_.findUnique.mockResolvedValueOnce(interimRow({ id: 'a', kind: 'annual', nipKey: '1234563218', uploadedById: 'u1' }));
      await expect(svc.uploadInterim('u1', await buildInterimXlsx(), null)).rejects.toMatchObject({ code: 'not_allowed' });
      expect(fs_.updateMany).not.toHaveBeenCalled();
    });

    it('uploadInterim skips prior-year and nip_mismatch checks', async () => {
      const { svc, fs_ } = setup({ nip: '9999999999', prior: { netResult: 1 }, next: { id: 'n', parsed: { previousYearMetrics: { netResult: 2 } } } });
      const res = await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      expect(fs_.findFirst).not.toHaveBeenCalled();
      expect(fs_.update).not.toHaveBeenCalled();
      expect(res.warnings).toEqual([]);
    });

    it('uploadInterim maps the result_mismatch parser warning', async () => {
      const { svc, fs_ } = setup();
      const rows: any = [
        ['A. Przychody podstawowej działalności operacyjnej', 100000],
        ['B. Koszty podstawowej działalności operacyjnej', 80000],
        ['F. Zysk/strata netto (A-B+C-D-E)', 5000],
      ];
      const res = await svc.uploadInterim('u1', await buildInterimXlsx({ rows }), null);
      expect(res.warnings).toEqual([{ code: 'result_mismatch' }]);
      expect(fs_.create.mock.calls[0][0].data.parsed.warnings).toEqual(['result_mismatch']);
    });

    it('XML upload marks the row annual and clears rawFile', async () => {
      const { svc, fs_ } = setup();
      const res = await svc.upload('u1', xml2025, null);
      const data = fs_.create.mock.calls[0][0].data;
      expect(data.kind).toBe('annual');
      expect(data.rawFile).toBeNull();
      expect(data.rawXml).toBe(xml2025);
      expect(res.kind).toBe('annual');
    });

    it('XML prior-year checks look at annual rows only', async () => {
      const { svc, fs_ } = setup();
      await svc.upload('u1', xml2025, null);
      expect(fs_.findFirst).toHaveBeenCalledTimes(2);
      for (const [arg] of fs_.findFirst.mock.calls) expect(arg.where).toMatchObject({ kind: 'annual' });
    });

    it('getByYear and compare filter kind annual', async () => {
      const { svc, fs_ } = setup();
      await svc.getByYear('u1', 2025);
      await svc.compare('u1', [2024, 2025]);
      expect(fs_.findMany.mock.calls[0][0].where).toMatchObject({ kind: 'annual' });
      expect(fs_.findMany.mock.calls[1][0].where).toMatchObject({ kind: 'annual' });
    });

    it('list returns both kinds', async () => {
      const { svc, fs_ } = setup();
      fs_.findMany.mockResolvedValue([interimRow({}), row({ id: 'a1', kind: 'annual', parsed: {} })]);
      const res = await svc.list('u1');
      expect(fs_.findMany.mock.calls[0][0].where).not.toHaveProperty('kind');
      expect(res.map(r => r.kind)).toEqual(['interim', 'annual']);
    });

    it('getLatestInterim picks newest YTD row', async () => {
      const { svc, fs_ } = setup();
      fs_.findMany.mockResolvedValueOnce([interimRow({ parsed: { warnings: [], header: { periodTo: '2026-12-12' } } })]);
      const res = await svc.getLatestInterim('u1', 2026);
      const arg = fs_.findMany.mock.calls[0][0];
      expect(arg.where).toEqual({
        scopeType: 'organization',
        scopeId: 'org-1',
        kind: 'interim',
        fiscalYear: 2026,
        periodFrom: new Date('2026-01-01T00:00:00.000Z'),
      });
      expect(arg.orderBy).toEqual([{ periodTo: 'desc' }, { updatedAt: 'desc' }]);
      expect(arg.take).toBe(1);
      expect(arg.select.rawFile).toBeUndefined();
      expect(res?.id).toBe('i1');
      expect(res?.kind).toBe('interim');
      expect(res?.parsed).toEqual({ warnings: [], header: { periodTo: '2026-12-12' } });
    });

    it('getLatestInterim filters by nipKey only when nip is given; null when none', async () => {
      const { svc, fs_ } = setup();
      const res = await svc.getLatestInterim('u1', 2026, '123-456-32-18');
      expect(fs_.findMany.mock.calls[0][0].where.nipKey).toBe('1234563218');
      expect(res).toBeNull();
    });

    it('STATEMENT_SELECT never includes rawXml or rawFile', async () => {
      const stored = interimRow({ scopeType: 'organization', scopeId: 'org-1', uploadedById: 'u1' });
      const { svc, fs_ } = setup({ existing: stored });
      await svc.list('u1');
      await svc.getByYear('u1', 2026);
      await svc.compare('u1', [2026]);
      await svc.getById('u1', 'i1');
      await svc.getLatestInterim('u1', 2026);
      await svc.uploadInterim('u1', await buildInterimXlsx(), null);
      await svc.upload('u1', xml2025, null);
      const calls = [...fs_.findMany.mock.calls, ...fs_.findUnique.mock.calls, ...fs_.findFirst.mock.calls];
      expect(calls.length).toBeGreaterThanOrEqual(8);
      for (const [arg] of calls) {
        expect(arg.select).toBeDefined();
        expect(arg.select.rawXml).toBeUndefined();
        expect(arg.select.rawFile).toBeUndefined();
        expect(arg.select.kind).toBe(true);
      }
    });
  });
});
