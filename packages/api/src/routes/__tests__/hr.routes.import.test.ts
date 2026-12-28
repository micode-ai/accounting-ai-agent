import express from 'express';
import request from 'supertest';
import { HrAdminOnlyError } from '../../services/hr/hr-access';
import { HrFileError } from '../../services/hr/wfirma-import/types';
import { HrImportError } from '../../services/hr/wfirma-import/hr-import.service';

const mockHr = {
  importHrFile: jest.fn(),
  listHrImports: jest.fn(),
  confirmHrImport: jest.fn(),
  exportEmployeesForWfirma: jest.fn(),
  getEmployeeById: jest.fn(),
};

jest.mock('../../services/hr/hr.instance', () => ({ hrService: mockHr }));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    return next();
  },
}));
jest.mock('../../middleware/rate-limiter.middleware', () => ({
  rateLimiter: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

import hrRoutes from '../hr.routes';

const app = express();
app.use(express.json());
app.use('/api/hr', hrRoutes);

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const result = { importId: 'imp-1', kind: 'payroll', status: 'applied', summary: { created: 2 }, pending: [] };

beforeEach(() => Object.values(mockHr).forEach((m) => m.mockReset()));

describe('POST /api/hr/import', () => {
  it('imports a file and returns the summary', async () => {
    mockHr.importHrFile.mockResolvedValue(result);
    const res = await request(app).post('/api/hr/import').attach('file', Buffer.from('x'), { filename: 'Tabela.xlsx', contentType: XLSX });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: result });
    expect(mockHr.importHrFile).toHaveBeenCalledWith('u1', expect.any(Buffer), 'Tabela.xlsx');
  });

  it('accepts a csv', async () => {
    mockHr.importHrFile.mockResolvedValue(result);
    const res = await request(app).post('/api/hr/import').attach('file', Buffer.from('a;b'), { filename: 'lista.csv', contentType: 'text/csv' });
    expect(res.status).toBe(200);
  });

  it('member gets 403 hr_admin_only', async () => {
    mockHr.importHrFile.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).post('/api/hr/import').attach('file', Buffer.from('x'), { filename: 'a.xlsx', contentType: XLSX });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'hr_admin_only' });
  });

  it('unrelated spreadsheet gets 422 not_hr_file', async () => {
    mockHr.importHrFile.mockRejectedValue(new HrFileError('not_hr_file'));
    const res = await request(app).post('/api/hr/import').attach('file', Buffer.from('x'), { filename: 'a.xlsx', contentType: XLSX });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'not_hr_file' });
  });

  it('a file over 5 MB gets 413 file_too_large', async () => {
    const res = await request(app).post('/api/hr/import').attach('file', Buffer.alloc(6 * 1024 * 1024), { filename: 'a.xlsx', contentType: XLSX });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'file_too_large' });
    expect(mockHr.importHrFile).not.toHaveBeenCalled();
  });

  it('a pdf gets 400 invalid_file', async () => {
    const res = await request(app).post('/api/hr/import').attach('file', Buffer.from('%PDF'), { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_file' });
  });

  it('no file gets 400 invalid_file', async () => {
    const res = await request(app).post('/api/hr/import');
    expect(res.status).toBe(400);
  });
});

describe('imports list and confirm', () => {
  it('GET /imports lists recent imports', async () => {
    mockHr.listHrImports.mockResolvedValue([{ id: 'imp-1' }]);
    const res = await request(app).get('/api/hr/imports');
    expect(res.body).toEqual({ success: true, data: [{ id: 'imp-1' }] });
  });

  it('confirm with a bad payload gets 400', async () => {
    const res = await request(app).post('/api/hr/imports/imp-1/confirm').send({ assign: [{ index: -1, employeeId: 'nope' }] });
    expect(res.status).toBe(400);
    expect(mockHr.confirmHrImport).not.toHaveBeenCalled();
  });

  it('confirm passes the payload', async () => {
    mockHr.confirmHrImport.mockResolvedValue(result);
    const payload = { assign: [{ index: 2, employeeId: '6f1c2b1e-1111-4111-8111-111111111111' }], skip: [3] };
    const res = await request(app).post('/api/hr/imports/imp-1/confirm').send(payload);
    expect(res.status).toBe(200);
    expect(mockHr.confirmHrImport).toHaveBeenCalledWith('u1', 'imp-1', payload);
  });

  it('confirm of an applied import gets 409', async () => {
    mockHr.confirmHrImport.mockRejectedValue(new HrImportError('hr_import_not_pending'));
    const res = await request(app).post('/api/hr/imports/imp-1/confirm').send({ skip: [0] });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'hr_import_not_pending' });
  });

  it('confirm of an unknown import gets 404', async () => {
    mockHr.confirmHrImport.mockRejectedValue(new HrImportError('hr_import_not_found'));
    const res = await request(app).post('/api/hr/imports/imp-x/confirm').send({});
    expect(res.status).toBe(404);
  });
});

describe('GET /api/hr/employees/export/wfirma', () => {
  it('returns a CSV attachment', async () => {
    mockHr.exportEmployeesForWfirma.mockResolvedValue('﻿Imię,Nazwisko\r\n');
    const res = await request(app).get('/api/hr/employees/export/wfirma');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="pracownicy_wfirma.csv"');
    expect(res.text).toContain('Imię,Nazwisko');
    expect(mockHr.getEmployeeById).not.toHaveBeenCalled();
  });

  it('member gets 403', async () => {
    mockHr.exportEmployeesForWfirma.mockRejectedValue(new HrAdminOnlyError());
    const res = await request(app).get('/api/hr/employees/export/wfirma');
    expect(res.status).toBe(403);
  });
});
