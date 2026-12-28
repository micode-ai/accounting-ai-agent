import express from 'express';
import request from 'supertest';

const mockSvc = { upload: jest.fn(), uploadInterim: jest.fn(), list: jest.fn(), getById: jest.fn(), delete: jest.fn() };
const mockUserFind = jest.fn();
let authed = true;

jest.mock('../../services/financial-statements/financial-statement.instance', () => ({
  financialStatementService: mockSvc,
}));
jest.mock('../../lib/prisma', () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFind(...a) } },
}));
jest.mock('../../middleware/rate-limiter.middleware', () => ({
  rateLimiter: () => (_q: unknown, _s: unknown, n: () => void) => n(),
}));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!authed) {
      res.status(401).json({ success: false, error: 'unauthorized' });
      return;
    }
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    next();
  },
}));
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import financialStatementRoutes from '../financial-statement.routes';
import { StatementParseError } from '../../services/financial-statements/statement.types';
import { StatementAccessError } from '../../services/financial-statements/financial-statement.service';
import { parseInterimRzis } from '../../services/financial-statements/interim-rzis-parser';
import { buildInterimXlsx } from '../../services/financial-statements/__tests__/xlsx-fixture';

const app = express();
app.use(express.json());
app.use('/api/financial-statements', financialStatementRoutes);

const ID = '11111111-1111-4111-8111-111111111111';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const xml = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><JednostkaMikro/>', 'utf8');

beforeEach(() => {
  authed = true;
  Object.values(mockSvc).forEach((m) => m.mockReset());
  mockUserFind.mockReset();
  mockUserFind.mockResolvedValue({ locale: 'pl' });
});

describe('financial-statement routes', () => {
  it('upload .xml with text/xml -> 200 and service gets text + file name', async () => {
    mockSvc.upload.mockResolvedValue({ id: ID });
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'sprawozdanie.xml', contentType: 'text/xml' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { id: ID } });
    expect(mockSvc.upload).toHaveBeenCalledWith('u1', xml.toString('utf8'), 'sprawozdanie.xml');
  });

  it('upload non-xml file -> 400 invalid_file', async () => {
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', Buffer.from('89504e47', 'hex'), { filename: 'a.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_file');
    expect(mockSvc.upload).not.toHaveBeenCalled();
  });

  it('upload without file -> 400 invalid_file', async () => {
    const res = await request(app).post('/api/financial-statements/upload');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_file');
  });

  it('upload 6 MB -> 413 file_too_large', async () => {
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', Buffer.alloc(6 * 1024 * 1024, 'a'), { filename: 'big.xml', contentType: 'text/xml' });
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('file_too_large');
    expect(mockSvc.upload).not.toHaveBeenCalled();
  });

  it('unsupported_format from service -> 422 with localized message', async () => {
    mockSvc.upload.mockRejectedValue(new StatementParseError('unsupported_format'));
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'a.xml', contentType: 'application/xml' });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('unsupported_format');
    expect(res.body.message).toBe('To nie jest obsługiwane sprawozdanie finansowe (e-Sprawozdanie) ani śródroczny RZiS z wFirma.');
  });

  it('message follows the user locale', async () => {
    mockUserFind.mockResolvedValue({ locale: 'en' });
    mockSvc.upload.mockRejectedValue(new StatementParseError('invalid_xml'));
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'a.xml', contentType: 'text/xml' });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Could not read/);
  });

  it('non-mikro variant -> 422 unsupported_format with the dedicated message', async () => {
    mockSvc.upload.mockRejectedValue(new StatementParseError('unsupported_format', 'x', 'mala'));
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'a.xml', contentType: 'text/xml' });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('unsupported_format');
    expect(res.body.message).toBe('Na razie obsługujemy tylko sprawozdania jednostek mikro.');
  });

  it('a valid body locale wins over the stored user locale; invalid one is ignored', async () => {
    mockSvc.upload.mockRejectedValue(new StatementParseError('invalid_xml'));
    const ru = await request(app)
      .post('/api/financial-statements/upload')
      .field('locale', 'ru')
      .attach('file', xml, { filename: 'a.xml', contentType: 'text/xml' });
    expect(ru.body.message).toMatch(/Не удалось прочитать/);
    const bad = await request(app)
      .post('/api/financial-statements/upload')
      .field('locale', 'de')
      .attach('file', xml, { filename: 'a.xml', contentType: 'text/xml' });
    expect(bad.body.message).toMatch(/Nie udało się odczytać/);
  });

  it('accepts a mimetype with parameters (text/xml; charset=utf-8)', async () => {
    mockSvc.upload.mockResolvedValue({ id: ID });
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'a.xml', contentType: 'text/xml; charset=utf-8' });
    expect(res.status).toBe(200);
  });

  it('truncates the stored file name to 255 characters', async () => {
    mockSvc.upload.mockResolvedValue({ id: ID });
    const name = `${'a'.repeat(300)}.xml`;
    await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: name, contentType: 'text/xml' });
    expect(mockSvc.upload.mock.calls[0][2]).toHaveLength(255);
  });

  it('not_allowed from service -> 403', async () => {
    mockSvc.upload.mockRejectedValue(new StatementAccessError('not_allowed'));
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'a.xml', contentType: 'text/xml' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('not_allowed');
  });

  it('unauthenticated -> 401', async () => {
    authed = false;
    const res = await request(app).get('/api/financial-statements');
    expect(res.status).toBe(401);
  });

  it('GET / returns list', async () => {
    mockSvc.list.mockResolvedValue([{ id: ID }]);
    const res = await request(app).get('/api/financial-statements');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: [{ id: ID }] });
    expect(mockSvc.list).toHaveBeenCalledWith('u1');
  });

  it('GET /:id returns row; not_found -> 404; non-uuid -> 400', async () => {
    mockSvc.getById.mockResolvedValueOnce({ id: ID });
    const ok = await request(app).get(`/api/financial-statements/${ID}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({ id: ID });

    mockSvc.getById.mockRejectedValueOnce(new StatementAccessError('not_found'));
    const nf = await request(app).get(`/api/financial-statements/${ID}`);
    expect(nf.status).toBe(404);
    expect(nf.body.error).toBe('not_found');

    const bad = await request(app).get('/api/financial-statements/abc');
    expect(bad.status).toBe(400);
  });

  it('DELETE /:id -> 204; non-uuid -> 400; not_allowed -> 403', async () => {
    mockSvc.delete.mockResolvedValueOnce(undefined);
    const ok = await request(app).delete(`/api/financial-statements/${ID}`);
    expect(ok.status).toBe(204);
    expect(mockSvc.delete).toHaveBeenCalledWith('u1', ID);

    const bad = await request(app).delete('/api/financial-statements/not-a-uuid');
    expect(bad.status).toBe(400);

    mockSvc.delete.mockRejectedValueOnce(new StatementAccessError('not_allowed'));
    const forbidden = await request(app).delete(`/api/financial-statements/${ID}`);
    expect(forbidden.status).toBe(403);
  });
  it('accepts .xlsx with spreadsheet mimetype and calls uploadInterim', async () => {
    mockSvc.uploadInterim.mockResolvedValue({ id: ID, kind: 'interim' });
    const file = await buildInterimXlsx();
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', file, { filename: 'RZiS.XLSX', contentType: XLSX_MIME });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { id: ID, kind: 'interim' } });
    expect(mockSvc.upload).not.toHaveBeenCalled();
    const [userId, buf, name] = mockSvc.uploadInterim.mock.calls[0];
    expect(userId).toBe('u1');
    expect(Buffer.isBuffer(buf) && buf.equals(file)).toBe(true);
    expect(name).toBe('RZiS.XLSX');
  });

  it('accepts .xlsx with application/octet-stream', async () => {
    mockSvc.uploadInterim.mockResolvedValue({ id: ID });
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', await buildInterimXlsx(), { filename: 'rzis.xlsx', contentType: 'application/octet-stream' });
    expect(res.status).toBe(200);
    expect(mockSvc.uploadInterim).toHaveBeenCalled();
  });

  it('rejects .xlsx with image/png mimetype -> 400 invalid_file', async () => {
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', Buffer.from('89504e47', 'hex'), { filename: 'rzis.xlsx', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_file');
    expect(res.body.message).toMatch(/XLSX/);
    expect(mockSvc.uploadInterim).not.toHaveBeenCalled();
  });

  it('rejects .xml with the spreadsheet mimetype -> 400 invalid_file', async () => {
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', xml, { filename: 'a.xml', contentType: XLSX_MIME });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_file');
  });

  it('interim parse error unsupported_format -> 422 localized', async () => {
    mockUserFind.mockResolvedValue({ locale: 'en' });
    mockSvc.uploadInterim.mockRejectedValue(new StatementParseError('unsupported_format'));
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', await buildInterimXlsx(), { filename: 'rzis.xlsx', contentType: XLSX_MIME });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('unsupported_format');
    expect(res.body.message).toBe('This is not a supported financial statement (e-Sprawozdanie) or wFirma interim RZiS.');
  });

  it('interim period_in_future -> 422 localized in pl/en/ru', async () => {
    mockSvc.uploadInterim.mockRejectedValue(new StatementParseError('period_in_future'));
    const send = (locale: string) =>
      request(app)
        .post('/api/financial-statements/upload')
        .field('locale', locale)
        .attach('file', Buffer.from('x'), { filename: 'rzis.xlsx', contentType: XLSX_MIME });
    const pl = await send('pl');
    expect(pl.status).toBe(422);
    expect(pl.body.error).toBe('period_in_future');
    expect(pl.body.message).toMatch(/dzisiejszą lub wcześniejszą/);
    expect((await send('en')).body.message).toMatch(/today or earlier/);
    expect((await send('ru')).body.message).toMatch(/сегодня или раньше/);
  });

  it('xlsx extension with garbage bytes -> 422 invalid_xml', async () => {
    mockSvc.uploadInterim.mockImplementation((_u: string, buf: Buffer) => parseInterimRzis(buf));
    const res = await request(app)
      .post('/api/financial-statements/upload')
      .attach('file', Buffer.from('definitely not a zip'), { filename: 'rzis.xlsx', contentType: XLSX_MIME });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('invalid_xml');
  });
});
