/**
 * HR Tools — barrel re-export
 * All HR tool factories are defined in domain-specific files:
 *   hr-employees.tools.ts  — employee CRUD (5 tools)
 *   hr-contracts.tools.ts  — contract management (4 tools)
 *   hr-payroll.tools.ts    — payroll calculation & records (5 tools)
 *   hr-absences.tools.ts   — absences, vacation balance & summary (5 tools)
 */

export {
  createGetEmployeesTool,
  createGetEmployeeDetailsTool,
  createAddEmployeeTool,
  createUpdateEmployeeTool,
  createDeleteEmployeeTool,
} from './hr-employees.tools';

export {
  createGetHRContractsTool,
  createAddHRContractTool,
  createTerminateHRContractTool,
  createUpdateHRContractTool,
} from './hr-contracts.tools';

export {
  createCalculatePayrollTool,
  createSavePayrollRecordTool,
  createDeletePayrollRecordTool,
  createGetPayrollRecordsTool,
  createMarkPayrollPaidTool,
} from './hr-payroll.tools';

export {
  createAddAbsenceTool,
  createGetAbsencesTool,
  createUpdateAbsenceTool,
  createGetVacationBalanceTool,
  createGetHRSummaryTool,
} from './hr-absences.tools';

export { createListHrImportsTool, createConfirmHrImportTool } from './hr-import.tools';
export { createListHrChecksTool } from './hr-checks.tools';
