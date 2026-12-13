import type { ScopeSnapshot, SnapEmployee, SnapContract, SnapPayroll } from '../planner';

export function emp(o: Partial<SnapEmployee> = {}): SnapEmployee {
  return {
    id: 'e1', firstName: 'Jan', lastName: 'Kowalski', pesel: '44051401359', externalSource: 'wfirma',
    dateOfBirth: null, email: null, phone: null, bankAccount: null, taxOffice: null, street: null, zip: null, city: null,
    ...o,
  };
}

export function con(o: Partial<SnapContract> = {}): SnapContract {
  return {
    id: 'c1', employeeId: 'e1', type: 'board_resolution', status: 'active', source: 'wfirma',
    externalNumber: 'OZ 21/2026', startDate: new Date(Date.UTC(2026, 11, 1)), endDate: new Date(Date.UTC(2026, 11, 31)),
    baseSalaryGross: 6924.18, agreedNet: 5500, ...o,
  };
}

export function pay(o: Partial<SnapPayroll> = {}): SnapPayroll {
  return {
    id: 'p1', employeeId: 'e1', contractId: 'c1', period: '2026-12', source: 'wfirma', externalList: '1/12/2026',
    grossAmount: 6924.18, netAmount: 5500, totalEmployerCost: 6924.18, bonuses: 0, incomeTax: null,
    zusEmployeeTotal: null, zusEmployerTotal: null, paidAmount: 5500, remainingAmount: 0,
    paidAt: new Date(Date.UTC(2026, 11, 1)), ...o,
  };
}

export function snap(o: Partial<ScopeSnapshot> = {}): ScopeSnapshot {
  return { employees: [], contracts: [], payrolls: [], ...o };
}

export const TODAY = new Date(Date.UTC(2026, 11, 13));
