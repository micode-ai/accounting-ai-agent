jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import fs from 'fs';
import path from 'path';
import { FinancialStatementService, StatementAccessError } from '../financial-statement.service';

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

function setup(opts: { user?: any; existing?: any; prior?: any; next?: any; nip?: string | null } = {}) {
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
  return { svc: new FinancialStatementService({ prisma, getCompanyNip }), fs_, prisma, getCompanyNip };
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
});
