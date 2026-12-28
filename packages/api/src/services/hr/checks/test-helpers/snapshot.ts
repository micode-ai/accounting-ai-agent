import type { CheckSnapshot } from '../types';

type Snap = CheckSnapshot;
export type Row = Snap['payrolls'][number];
export type Contract = Snap['contracts'][number];

export const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

export function snap(p: Partial<Snap> = {}): Snap {
  return {
    today: d(2026, 12, 11),
    employees: [{ id: 'e1', firstName: 'Anna', lastName: 'Testowa', deleted: false }],
    contracts: [],
    payrolls: [],
    absences: [],
    imports: [],
    mutedEmployeeIds: [],
    ...p,
  };
}

export function contract(p: Partial<Contract> = {}): Contract {
  return {
    id: 'c1', employeeId: 'e1', type: 'employment', status: 'active', startDate: d(2026, 1, 1), endDate: null,
    costDeductionRate: null, pit2Filed: true, updatedAt: d(2025, 12, 1), ...p,
  };
}

let seq = 0;
export function row(period: string, p: Partial<Row> = {}): Row {
  seq += 1;
  return {
    id: `p${seq}`, employeeId: 'e1', contractId: 'c1', period, source: 'calculated', externalList: '',
    grossAmount: 5000, bonuses: 0, netAmount: 3600, incomeTax: 300, zusEmployeeTotal: null, zusEmployerTotal: null,
    taxBase: 4000, paidAt: d(2026, 1, 1), createdAt: d(2025, 12, 2), ...p,
  };
}

export const months = (from: number, to: number, year = 2026) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${year}-${String(from + i).padStart(2, '0')}`);
