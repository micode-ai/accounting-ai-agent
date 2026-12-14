/**
 * HR Routes
 * API endpoints for employee management, contracts, payroll, and absences
 */

import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { hrService } from '../services/hr/hr.instance';
import { logger } from '../utils/logger';
import { z } from 'zod';
import {
  CreateEmployeeSchema,
  UpdateEmployeeSchema,
  CreateContractSchema,
  UpdateContractSchema,
  CreateAbsenceSchema,
  UpdateAbsenceSchema,
  PaymentType,
  ContractStatus,
  AbsenceType,
} from '../types/hr.types';
import multer from 'multer';
import { HrAdminOnlyError, HrLinkError, HrWfirmaRecordError } from '../services/hr/hr-access';
import { HrFileError } from '../services/hr/wfirma-import/types';
import { PayrollMonthError } from '../services/hr/payroll-month.service';
import { HrImportError } from '../services/hr/wfirma-import/hr-import.service';
import { HrChecksError } from '../services/hr/checks/hr-checks.service';
import { PayslipError } from '../services/hr/payslip/payslip.service';
import { rateLimiter } from '../middleware/rate-limiter.middleware';

/** Error name/code only: Prisma messages can echo query arguments (PESEL, salaries). */
function errorKind(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown };
  return String(e?.code ?? e?.name ?? 'unknown');
}

const router = Router();

/** Access errors from the HR services: 403 for members writing organization data, 409/400 for linking. */
function hrAccessError(error: unknown): { status: number; body: { error: string } } | null {
  if (error instanceof HrAdminOnlyError) return { status: 403, body: { error: error.code } };
  if (error instanceof HrLinkError) {
    return { status: error.code === 'hr_link_taken' ? 409 : 400, body: { error: error.code } };
  }
  if (error instanceof HrWfirmaRecordError) return { status: 409, body: { error: error.code } };
  if (error instanceof HrFileError) {
    return { status: error.code === 'not_hr_file' ? 422 : 400, body: { error: error.code } };
  }
  if (error instanceof PayrollMonthError) {
    return { status: error.code === 'already_saved' ? 409 : 404, body: { error: error.code } };
  }
  if (error instanceof HrChecksError) {
    return { status: error.code === 'hr_employee_not_found' ? 404 : 400, body: { error: error.code } };
  }
  if (error instanceof PayslipError) {
    const notFound = error.code === 'hr_payslips_empty' || error.code === 'hr_payslip_not_found';
    return { status: notFound ? 404 : 400, body: { error: error.code } };
  }
  if (error instanceof HrImportError) {
    const status = { hr_import_not_found: 404, hr_import_not_pending: 409, hr_invalid_assignment: 400 }[error.code];
    return { status, body: { error: error.code } };
  }
  return null;
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** wFirma HR exports: .xlsx or .csv, one file, in memory only (never written to disk). */
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const name = file.originalname.toLowerCase();
    if (name.endsWith('.xlsx') || name.endsWith('.csv')) cb(null, true);
    else cb(new HrFileError('invalid_file'));
  },
});

const ConfirmImportSchema = z.object({
  assign: z.array(z.object({ index: z.number().int().min(0), employeeId: z.string().uuid() })).max(1000).optional(),
  create: z.array(z.number().int().min(0)).max(1000).optional(),
  skip: z.array(z.number().int().min(0)).max(1000).optional(),
});

// All routes require authentication
router.use(authenticate);

// ============================================
// PAYROLL CHECKS (admin or JDG owner)
// ============================================

/** Runs an HR call returning JSON (checks, employer) and maps access errors; 500 logs the error kind only. */
async function checksCall(req: Request, res: Response, what: string, fn: () => Promise<unknown>) {
  try {
    const data = await fn();
    return res.json({ success: true, data: data ?? null });
  } catch (error) {
    const mapped = hrAccessError(error);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    logger.error(`HR ${what} failed`, { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: `Failed to ${what}` });
  }
}

const EmployeeIdParam = z.string().uuid();

/**
 * GET /api/hr/checks
 * Open payroll checks with counts by severity and the employees muted from reconciliation
 */
router.get('/checks', (req: Request, res: Response) =>
  checksCall(req, res, 'list checks', () => hrService.listHrChecks(req.user!.userId)));

/**
 * POST|DELETE /api/hr/checks/mute/:employeeId
 * Stop (or resume) reconciling one employee against our calculation
 */
router.post('/checks/mute/:employeeId', (req: Request, res: Response) => {
  if (!EmployeeIdParam.safeParse(req.params.employeeId).success) return res.status(400).json({ error: 'Validation error' });
  return checksCall(req, res, 'mute reconciliation', () => hrService.muteHrReconciliation(req.user!.userId, req.params.employeeId));
});

router.delete('/checks/mute/:employeeId', (req: Request, res: Response) => {
  if (!EmployeeIdParam.safeParse(req.params.employeeId).success) return res.status(400).json({ error: 'Validation error' });
  return checksCall(req, res, 'unmute reconciliation', () => hrService.unmuteHrReconciliation(req.user!.userId, req.params.employeeId));
});

/**
 * POST|DELETE /api/hr/checks/:key/dismiss
 * Mark a check as "checked, all fine" (or undo)
 */
router.post('/checks/:key/dismiss', (req: Request, res: Response) =>
  checksCall(req, res, 'dismiss check', () => hrService.dismissHrCheck(req.user!.userId, req.params.key)));

router.delete('/checks/:key/dismiss', (req: Request, res: Response) =>
  checksCall(req, res, 'undo dismiss', () => hrService.undismissHrCheck(req.user!.userId, req.params.key)));

// ============================================
// PAYSLIPS (PDF) AND EMPLOYER
// ============================================

const PeriodParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const RecordIdParam = z.string().uuid();
const EmployerSchema = z.object({ nip: z.string().max(20).nullable() });

/** Sends a PDF as a download; maps access/payslip errors; 500 logs the error kind only (no names, no amounts). */
async function sendPdf(req: Request, res: Response, what: string, fn: () => Promise<{ buffer: Buffer; fileName: string }>) {
  try {
    const { buffer, fileName } = await fn();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(buffer);
  } catch (error) {
    const mapped = hrAccessError(error);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    logger.error(`HR ${what} failed`, { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: `Failed to ${what}` });
  }
}

/**
 * GET /api/hr/payroll/payslips.pdf?period=YYYY-MM
 * Every payslip of a month in one PDF (admin or JDG owner)
 */
router.get('/payroll/payslips.pdf', (req: Request, res: Response) => {
  const period = PeriodParam.safeParse(req.query.period);
  if (!period.success) return res.status(400).json({ error: 'Validation error' });
  return sendPdf(req, res, 'download month payslips', () => hrService.downloadMonthPayslips(req.user!.userId, period.data));
});

/**
 * GET /api/hr/payroll/:id/payslip.pdf
 * One payslip; a member only for their own records, without employer-side figures
 */
router.get('/payroll/:id/payslip.pdf', (req: Request, res: Response) => {
  if (!RecordIdParam.safeParse(req.params.id).success) return res.status(400).json({ error: 'Validation error' });
  return sendPdf(req, res, 'download payslip', () => hrService.downloadPayslip(req.user!.userId, req.params.id));
});

/**
 * GET|PUT /api/hr/employer
 * Employer name and NIP printed on payslips; the NIP is set by an org admin
 */
router.get('/employer', (req: Request, res: Response) =>
  checksCall(req, res, 'load employer', () => hrService.getEmployer(req.user!.userId)));

router.put('/employer', (req: Request, res: Response) => {
  const body = EmployerSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: 'Validation error' });
  return checksCall(req, res, 'save employer NIP', () => hrService.setEmployerNip(req.user!.userId, body.data.nip));
});

// ============================================
// WFIRMA IMPORT / EXPORT
// ============================================

/**
 * POST /api/hr/import
 * Import a wFirma HR export (employees, Umowy or Listy płac → Pozycje); admin only
 */
router.post('/import', rateLimiter({ windowMs: 60_000, max: 10 }), (req: Request, res: Response) => {
  importUpload.single('file')(req, res, async (err: unknown) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'file_too_large' });
    }
    if (err) {
      const mapped = hrAccessError(err);
      return res.status(mapped?.status ?? 400).json(mapped?.body ?? { error: 'invalid_file' });
    }
    if (!req.file) return res.status(400).json({ error: 'invalid_file' });
    try {
      const data = await hrService.importHrFile(req.user!.userId, req.file.buffer, req.file.originalname ?? 'import.xlsx');
      return res.json({ success: true, data });
    } catch (error) {
      const mapped = hrAccessError(error);
      if (mapped) return res.status(mapped.status).json(mapped.body);
      logger.error('HR import failed', { userId: req.user!.userId, error: errorKind(error) });
      return res.status(500).json({ error: 'import_failed' });
    }
  });
});

/**
 * GET /api/hr/imports
 * Recent wFirma imports of the caller's scope, with rows waiting for confirmation
 */
router.get('/imports', async (req: Request, res: Response) => {
  try {
    const data = await hrService.listHrImports(req.user!.userId);
    return res.json({ success: true, data });
  } catch (error) {
    const mapped = hrAccessError(error);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    logger.error('HR imports list failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to list imports' });
  }
});

/**
 * POST /api/hr/imports/:id/confirm
 * Apply held rows: assign to a card, create the person, or skip
 */
router.post('/imports/:id/confirm', async (req: Request, res: Response) => {
  const parsed = ConfirmImportSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Validation error', details: parsed.error.errors });
  try {
    const data = await hrService.confirmHrImport(req.user!.userId, req.params.id, parsed.data);
    return res.json({ success: true, data });
  } catch (error) {
    const mapped = hrAccessError(error);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    logger.error('HR import confirm failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to confirm import' });
  }
});

/**
 * GET /api/hr/employees/export/wfirma
 * Employees as a CSV for wFirma's "Importuj z pliku"; admin only
 */
router.get('/employees/export/wfirma', async (req: Request, res: Response) => {
  try {
    const csv = await hrService.exportEmployeesForWfirma(req.user!.userId);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pracownicy_wfirma.csv"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(csv);
  } catch (error) {
    const mapped = hrAccessError(error);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    logger.error('HR employee export failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to export employees' });
  }
});

// ============================================
// EMPLOYEE ROUTES
// ============================================

/**
 * GET /api/hr/employees
 * List employees with optional filters
 */
/**
 * GET /api/hr/access
 * Role of the caller in HR (admin | member | personal) and the card linked to them.
 */
router.get('/access', async (req: Request, res: Response) => {
  try {
    return res.status(200).json(await hrService.getAccessInfo(req.user!.userId));
  } catch (error) {
    logger.error('HR access info failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to load HR access' });
  }
});

const VacationBalanceQuery = z.object({
  employeeId: z.string().uuid(),
  year: z.coerce.number().int().min(2000).max(2100),
});

/**
 * GET /api/hr/vacation-balance?employeeId&year
 * Vacation balance from the employee's stored entitlement (20/26, default 26).
 */
router.get('/vacation-balance', async (req: Request, res: Response) => {
  const parsed = VacationBalanceQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.errors });
  try {
    const balance = await hrService.getVacationBalance(req.user!.userId, parsed.data.employeeId, parsed.data.year, undefined);
    if (!balance) return res.status(404).json({ error: 'Employee not found' });
    return res.status(200).json(balance);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('HR vacation balance failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to load vacation balance' });
  }
});

router.get('/employees', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { search, isActive, limit, offset, includeDeleted } = req.query;

    const employees = await hrService.getEmployees(userId, {
      search: search as string,
      isActive: isActive !== undefined ? isActive === 'true' : undefined,
      includeDeleted: includeDeleted === 'true',
      limit: limit ? parseInt(limit as string, 10) : 20,
      offset: offset ? parseInt(offset as string, 10) : 0,
    });

    return res.status(200).json(employees);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch employees', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to fetch employees' });
  }
});

/**
 * POST /api/hr/employees
 * Create a new employee
 */
router.post('/employees', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const parsed = CreateEmployeeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const employee = await hrService.createEmployee(userId, parsed.data);
    return res.status(201).json(employee);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to create employee', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to create employee' });
  }
});

/**
 * GET /api/hr/employees/:id
 * Get employee by ID
 */
router.get('/employees/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const employee = await hrService.getEmployeeById(userId, id);
    if (!employee) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    return res.status(200).json(employee);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch employee', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      employeeId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to fetch employee' });
  }
});

/**
 * PUT /api/hr/employees/:id
 * Update an employee
 */
router.put('/employees/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const { linkedUserEmail, ...body } = (req.body ?? {}) as { linkedUserEmail?: unknown } & Record<string, unknown>;
    const parsed = UpdateEmployeeSchema.safeParse(body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }
    const data = { ...parsed.data };
    // The web links a card by the member's email; '' or null unlinks.
    if (linkedUserEmail !== undefined) {
      if (linkedUserEmail === null || (typeof linkedUserEmail === 'string' && linkedUserEmail.trim() === '')) {
        data.linkedUserId = null;
      } else if (typeof linkedUserEmail === 'string') {
        const memberMatch = await hrService.findOrgMemberByEmail(userId, linkedUserEmail.trim());
        if (!memberMatch) return res.status(400).json({ error: 'hr_link_invalid' });
        data.linkedUserId = memberMatch.userId;
      } else {
        return res.status(400).json({ error: 'Invalid request' });
      }
    }

    const employee = await hrService.updateEmployee(userId, id, data);
    if (!employee) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    return res.status(200).json(employee);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to update employee', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      employeeId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to update employee' });
  }
});

/**
 * GET /api/hr/employees/:id/link-suggestion
 * Organization member whose email matches the employee's email (admin only)
 */
router.get('/employees/:id/link-suggestion', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const suggestion = await hrService.getLinkSuggestion(userId, req.params.id);
    return res.status(200).json({ suggestion });
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch link suggestion', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      employeeId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to fetch link suggestion' });
  }
});

/**
 * DELETE /api/hr/employees/:id
 * Soft delete an employee
 */
router.delete('/employees/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const result = await hrService.deleteEmployee(userId, id);
    if (!result) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    return res.status(200).json({ success: true, id });
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to delete employee', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      employeeId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to delete employee' });
  }
});

// ============================================
// CONTRACT ROUTES
// ============================================

/**
 * GET /api/hr/contracts
 * List contracts with optional filters
 */
router.get('/contracts', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { employeeId, status, type, limit } = req.query;

    const contracts = await hrService.getContracts(userId, {
      employeeId: employeeId as string,
      status: status as ContractStatus,
      type: type as PaymentType,
      limit: listLimit(limit),
    });

    return res.status(200).json(contracts);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch contracts', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to fetch contracts' });
  }
});

/**
 * POST /api/hr/contracts
 * Create a new contract
 */
router.post('/contracts', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const parsed = CreateContractSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const contract = await hrService.createContract(userId, parsed.data);
    return res.status(201).json(contract);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to create contract', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to create contract' });
  }
});

/**
 * PUT /api/hr/contracts/:id
 * Update a contract
 */
router.put('/contracts/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const parsed = UpdateContractSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const contract = await hrService.updateContract(userId, id, parsed.data);
    if (!contract) {
      return res.status(404).json({ error: 'Contract not found' });
    }

    return res.status(200).json(contract);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to update contract', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      contractId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to update contract' });
  }
});

/**
 * PATCH /api/hr/contracts/:id/terminate
 * Terminate a contract
 */
router.patch('/contracts/:id/terminate', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const endDateSchema = z.object({
      endDate: z.coerce.date(),
    });

    const parsed = endDateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const contract = await hrService.terminateContract(userId, id, parsed.data.endDate);
    if (!contract) {
      return res.status(404).json({ error: 'Contract not found' });
    }

    return res.status(200).json(contract);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to terminate contract', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      contractId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to terminate contract' });
  }
});

// ============================================
// PAYROLL ROUTES
// ============================================

/**
 * GET /api/hr/payroll
 * List payroll records with optional filters
 */
/** ?limit=N for list routes: 1..100, otherwise the service default. */
function listLimit(raw: unknown): number | undefined {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : undefined;
}

const PeriodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const MonthPreviewSchema = z.object({ period: PeriodSchema });
const PayrollBatchSchema = z.object({
  period: PeriodSchema,
  rows: z.array(z.object({
    contractId: z.string().uuid(),
    bonuses: z.number().min(0).optional(),
    deductions: z.number().min(0).optional(),
  })).min(1).max(200),
});

/**
 * POST /api/hr/payroll/calculate-month { period }
 * Preview of the month for every monthly contract; skips wFirma months and contracts already saved. Admin only.
 */
router.post('/payroll/calculate-month', async (req: Request, res: Response) => {
  const parsed = MonthPreviewSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.errors });
  try {
    return res.status(200).json(await hrService.previewPayrollMonth(req.user!.userId, parsed.data.period));
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('HR month preview failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to calculate the month' });
  }
});

/**
 * POST /api/hr/payroll/batch { period, rows }
 * Saves the chosen rows in one transaction (all or nothing). Admin only.
 */
router.post('/payroll/batch', async (req: Request, res: Response) => {
  const parsed = PayrollBatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.errors });
  try {
    return res.status(201).json(await hrService.savePayrollBatch(req.user!.userId, parsed.data.period, parsed.data.rows));
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('HR payroll batch failed', { userId: req.user!.userId, error: errorKind(error) });
    return res.status(500).json({ error: 'Failed to save the month' });
  }
});

const PayrollListQuery = z.object({
  employeeId: z.string().optional(),
  period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  periodFrom: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  periodTo: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  /** The web month table needs every row (the service default is 20). */
  limit: z.coerce.number().int().min(1).max(500).optional(),
  scope: z.enum(['hr']).optional(),
});

router.get('/payroll', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const q = PayrollListQuery.safeParse(req.query);
    if (!q.success) return res.status(400).json({ error: 'Invalid request', details: q.error.errors });
    const { employeeId, period, year, limit, scope } = q.data;
    const periodFrom = year ? `${year}-01` : q.data.periodFrom;
    const periodTo = year ? `${year}-12` : q.data.periodTo;

    const records = await hrService.getPayrollRecords(userId, { employeeId, period, periodFrom, periodTo, limit, scope });

    return res.status(200).json(records);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch payroll records', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to fetch payroll records' });
  }
});

/**
 * POST /api/hr/payroll/calculate
 * Calculate payroll without saving
 */
const payrollCalculateSchema = z.object({
  contractId: z.string().uuid(),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  bonuses: z.number().min(0).optional(),
  deductions: z.number().min(0).optional(),
});

router.post('/payroll/calculate', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const parsed = payrollCalculateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const { contractId, period, bonuses, deductions } = parsed.data;
    const calculation = await hrService.calculatePayroll(userId, contractId, period, bonuses, deductions);
    return res.status(200).json(calculation);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to calculate payroll', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to calculate payroll' });
  }
});

/**
 * POST /api/hr/payroll
 * Calculate and save payroll record
 */
router.post('/payroll', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const parsed = payrollCalculateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const { contractId, period, bonuses, deductions } = parsed.data;
    const record = await hrService.savePayrollRecord(userId, contractId, period, bonuses, deductions);
    return res.status(201).json(record);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to create payroll record', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to create payroll record' });
  }
});

/**
 * DELETE /api/hr/payroll/:id
 * Delete a payroll record
 */
router.delete('/payroll/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const result = await hrService.deletePayrollRecord(userId, id);
    if (!result) {
      return res.status(404).json({ error: 'Payroll record not found' });
    }

    return res.status(200).json({ success: true, id });
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to delete payroll record', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      payrollId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to delete payroll record' });
  }
});

const payrollPaidSchema = z.object({
  paid: z.boolean().default(true),
  paidAt: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.coerce.date().optional()),
});

/**
 * PATCH /api/hr/payroll/:id/paid
 * Mark a payroll record as paid (paidAt, default now) or unpaid ({ paid: false })
 */
router.patch('/payroll/:id/paid', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const parsed = payrollPaidSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    }
    const { paid, paidAt } = parsed.data;

    const record = await hrService.markPayrollPaid(userId, req.params.id, paid, paid ? paidAt : undefined);
    if (!record) return res.status(404).json({ error: 'Payroll record not found' });

    return res.status(200).json(record);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to mark payroll record paid', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      payrollId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to update payroll record' });
  }
});

// ============================================
// ABSENCE ROUTES
// ============================================

/**
 * GET /api/hr/absences
 * List absences with optional filters
 */
router.get('/absences', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { employeeId, type, year, limit } = req.query;

    const absences = await hrService.getAbsences(userId, {
      employeeId: employeeId as string,
      type: type as AbsenceType,
      year: year ? parseInt(year as string, 10) : undefined,
      limit: listLimit(limit),
    });

    return res.status(200).json(absences);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch absences', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to fetch absences' });
  }
});

/**
 * POST /api/hr/absences
 * Create a new absence
 */
router.post('/absences', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const parsed = CreateAbsenceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const absence = await hrService.createAbsence(userId, parsed.data);
    return res.status(201).json(absence);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to create absence', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to create absence' });
  }
});

/**
 * PUT /api/hr/absences/:id
 * Update an absence
 */
router.put('/absences/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const parsed = UpdateAbsenceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: parsed.error.errors,
      });
    }

    const absence = await hrService.updateAbsence(userId, id, parsed.data);
    if (!absence) {
      return res.status(404).json({ error: 'Absence not found' });
    }

    return res.status(200).json(absence);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to update absence', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      absenceId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to update absence' });
  }
});

/**
 * DELETE /api/hr/absences/:id
 * Delete an absence
 */
router.delete('/absences/:id', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const { id } = req.params;

    const result = await hrService.deleteAbsence(userId, id);
    if (!result) {
      return res.status(404).json({ error: 'Absence not found' });
    }

    return res.status(200).json({ success: true, id });
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to delete absence', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
      absenceId: req.params.id,
    });
    return res.status(500).json({ error: 'Failed to delete absence' });
  }
});

// ============================================
// SUMMARY ROUTE
// ============================================

/**
 * GET /api/hr/summary
 * Get HR summary (total employees, active contracts, payroll fund)
 */
router.get('/summary', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const summary = await hrService.getHRSummary(userId);
    return res.status(200).json(summary);
  } catch (error) {
    const accessError = hrAccessError(error);
    if (accessError) return res.status(accessError.status).json(accessError.body);
    logger.error('Failed to fetch HR summary', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userId: req.user?.userId,
    });
    return res.status(500).json({ error: 'Failed to fetch HR summary' });
  }
});

export default router;
