import fs from 'fs';
import path from 'path';
import { FinancialStatementService, StatementAccessError } from '../financial-statement.service';

const fx = (n: string) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const xml2025 = fx('mikro-2025-new.xml');
const xml2024 = fx('mikro-2024-old.xml');

const KEY = 'scopeType_scopeId_nipKey_periodFrom_periodTo';

function setup(opts: { user?: any; existing?: any; prior?: any; next?: any; nip?: string | null } = {}) {
  const fs_ = {
    findUnique: jest.fn().mockResolvedValue(opts.existing ?? null),
    findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
      if (where.periodTo) return opts.prior ?? null;
      if (where.periodFrom) return opts.next ?? null;
      return null;
    }),
    upsert: jest.fn().mockImplementation(async ({ create }: any) => ({ id: 'new-id', ...create })),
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
    const arg = fs_.upsert.mock.calls[0][0];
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
    const { svc } = setup({ existing: { id: 'x', uploadedById: 'u1' } });
    expect((await svc.upload('u1', xml2025, null)).replaced).toBe(true);
  });

  it('replace by non-uploader member is rejected', async () => {
    const { svc, fs_ } = setup({ existing: { id: 'x', uploadedById: 'admin' } });
    await expect(svc.upload('u1', xml2025, null)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(svc.upload('u1', xml2025, null)).rejects.toBeInstanceOf(StatementAccessError);
    expect(fs_.upsert).not.toHaveBeenCalled();
  });

  it('replace by org admin allowed', async () => {
    const { svc, fs_ } = setup({
      user: { organizationId: 'org-1', orgMembershipStatus: 'active', orgRole: 'admin' },
      existing: { id: 'x', uploadedById: 'other' },
    });
    const res = await svc.upload('boss', xml2025, null);
    expect(res.replaced).toBe(true);
    expect(fs_.upsert).toHaveBeenCalled();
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
    expect(fs_.upsert.mock.calls[0][0].create.parsed.warnings).toContain('prior_year_mismatch');
  });

  it('prior_year_mismatch detected when older year uploaded second', async () => {
    const next = { parsed: { previousYearMetrics: { netResult: 11188.46, equity: 16188.46, revenue: 119433.5, totalAssets: 22550.09 } } };
    const { svc, fs_ } = setup({ next });
    const res = await svc.upload('u1', xml2024, null);
    const w = res.warnings.filter(x => x.code === 'prior_year_mismatch');
    expect(w).toContainEqual({ code: 'prior_year_mismatch', details: { field: 'netResult', stored: 12114.3, reported: 11188.46 } });
    expect(w).toContainEqual({ code: 'prior_year_mismatch', details: { field: 'equity', stored: 17114.3, reported: 16188.46 } });
    expect(fs_.findFirst.mock.calls.some(c => c[0].where.periodFrom?.getTime() === Date.UTC(2025, 0, 1))).toBe(true);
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
});
