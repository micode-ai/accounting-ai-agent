import { randomUUID } from 'crypto';
import type { CheckField, PayrollChange } from '../checks/types';
import type { ContractStatus, PaymentType } from '@prisma/client';
import { contractTypeFromLabel, matchByName, normalizeName } from './match';
import type { ContractRow, EmployeeRow, HrFileKind, ParsedHrFile, PayrollRow } from './types';

/**
 * Pure import planner: given the caller's HR scope (snapshot) and parsed rows, decides what to
 * create, update or hold. It writes nothing; HrImportService applies the operations.
 */

export interface SnapEmployee {
  id: string;
  firstName: string;
  lastName: string;
  pesel: string | null;
  externalSource: string | null;
  dateOfBirth: Date | null;
  email: string | null;
  phone: string | null;
  bankAccount: string | null;
  taxOffice: string | null;
  street: string | null;
  zip: string | null;
  city: string | null;
}

export interface SnapContract {
  id: string;
  employeeId: string;
  type: PaymentType;
  status: ContractStatus;
  source: 'manual' | 'wfirma';
  externalNumber: string | null;
  startDate: Date;
  endDate: Date | null;
  baseSalaryGross: number;
  agreedNet: number | null;
}

export interface SnapPayroll {
  id: string;
  employeeId: string;
  contractId: string;
  period: string;
  source: 'calculated' | 'wfirma';
  externalList: string;
  grossAmount: number;
  netAmount: number;
  totalEmployerCost: number;
  bonuses: number;
  incomeTax: number | null;
  zusEmployeeTotal: number | null;
  zusEmployerTotal: number | null;
  paidAmount: number | null;
  remainingAmount: number | null;
  paidAt: Date | null;
}

export interface ScopeSnapshot {
  employees: SnapEmployee[];
  contracts: SnapContract[];
  payrolls: SnapPayroll[];
}

export type SkipReason = 'unsupported_contract_type' | 'no_period' | 'unknown_contract_type' | 'duplicate_without_list';

export interface ImportSummary {
  /** Records of the file's kind created */
  created: number;
  /** Employee cards created for unknown people in a contracts/payroll file */
  cardsCreated: number;
  updated: number;
  unchanged: number;
  replacedCalculated: number;
  linkedContracts: number;
  skipped: { reason: SkipReason; count: number }[];
  held: number;
  missingTaxZus: boolean;
}

/** Employee data kept for a held row: never PESEL or bank account. */
export type HeldEmployeeData = Omit<EmployeeRow, 'pesel' | 'bankAccount'> & { hasPesel: boolean };

export interface PendingRow {
  index: number;
  kind: HrFileKind;
  name: string;
  reason: 'unknown_person' | 'ambiguous';
  candidates?: { employeeId: string; name: string }[];
  data: ContractRow | PayrollRow | HeldEmployeeData;
}

type EmployeeData = Partial<Omit<SnapEmployee, 'id'>>;

export type PlanOp =
  | { op: 'createEmployee'; id: string; data: EmployeeData & { firstName: string; lastName: string; externalSource: 'wfirma' } }
  | { op: 'updateEmployee'; id: string; data: EmployeeData }
  | {
      op: 'createContract';
      id: string;
      data: {
        employeeId: string;
        type: PaymentType;
        status: ContractStatus;
        startDate: Date;
        endDate: Date | null;
        baseSalaryGross: number;
        agreedNet: number | null;
        externalNumber: string;
        source: 'wfirma';
        pit2Filed: false;
      };
    }
  | { op: 'updateContract'; id: string; data: Partial<Omit<SnapContract, 'id' | 'employeeId' | 'type'>> }
  | { op: 'deletePayroll'; ids: string[] }
  | { op: 'createPayroll'; id: string; data: Omit<SnapPayroll, 'id'> }
  | { op: 'updatePayroll'; id: string; data: Partial<Omit<SnapPayroll, 'id'>> };

export interface ImportPlan {
  ops: PlanOp[];
  summary: ImportSummary;
  pending: PendingRow[];
  /** Amounts of existing wFirma payroll rows this import overwrites (for the re-import check). */
  changes: PayrollChange[];
  /** Payroll months of the rows applied (created, updated or unchanged); held and skipped rows excluded. */
  periods: string[];
}

/** Amount fields compared for the re-import check, by their payroll-check names. */
const CHANGE_FIELDS: [keyof SnapPayroll, CheckField][] = [
  ['grossAmount', 'gross'], ['netAmount', 'net'], ['incomeTax', 'tax'],
  ['zusEmployeeTotal', 'zusEmployee'], ['zusEmployerTotal', 'zusEmployer'],
];

export interface PlanOptions {
  today: Date;
  /** Create cards for unknown people. Default: only on the first import (no wFirma card in scope yet). */
  allowCreate?: (name: string) => boolean;
  /** Admin's choice for held rows: original row index → employee id. */
  assign?: Map<number, string>;
  /** Original row indexes (confirmation replays held rows); default 0..n-1. */
  indexes?: number[];
}

export function emptySummary(): ImportSummary {
  return { created: 0, cardsCreated: 0, updated: 0, unchanged: 0, replacedCalculated: 0, linkedContracts: 0, skipped: [], held: 0, missingTaxZus: false };
}

const EPS = 0.005;
const sameNum = (a: number | null, b: number | null) => (a == null || b == null ? a === b : Math.abs(a - b) < EPS);
const sameDate = (a: Date | null, b: Date | null) => (a == null || b == null ? a === b : a.getTime() === b.getTime());

function monthBounds(period: string): { start: Date; end: Date } {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
}

function contractStatus(from: Date | null, to: Date | null, today: Date): ContractStatus {
  const t = today.getTime();
  if (from && from.getTime() > t) return 'active';
  if (to && to.getTime() < t - 24 * 3600 * 1000 + 1) return 'terminated';
  return 'active';
}

class Planner {
  private readonly s: ScopeSnapshot;
  private readonly ops: PlanOp[] = [];
  private readonly pending: PendingRow[] = [];
  private readonly summary = emptySummary();
  private readonly changes: PayrollChange[] = [];
  private readonly periods = new Set<string>();
  private readonly skips = new Map<SkipReason, number>();
  private readonly allowCreate: (name: string) => boolean;

  constructor(snapshot: ScopeSnapshot, private readonly opts: PlanOptions) {
    this.s = {
      employees: snapshot.employees.map((e) => ({ ...e })),
      contracts: snapshot.contracts.map((c) => ({ ...c })),
      payrolls: snapshot.payrolls.map((p) => ({ ...p })),
    };
    const first = !snapshot.employees.some((e) => e.externalSource === 'wfirma');
    this.allowCreate = opts.allowCreate ?? (() => first);
  }

  result(): ImportPlan {
    this.summary.skipped = [...this.skips].map(([reason, count]) => ({ reason, count }));
    this.summary.held = this.pending.length;
    return { ops: this.ops, summary: this.summary, pending: this.pending, changes: this.changes, periods: [...this.periods].sort() };
  }

  private skip(reason: SkipReason) {
    this.skips.set(reason, (this.skips.get(reason) ?? 0) + 1);
  }

  private hold(index: number, kind: HrFileKind, name: string, reason: PendingRow['reason'], data: PendingRow['data'], ids: string[] = []) {
    const candidates = ids.length
      ? ids.map((id) => {
          const e = this.s.employees.find((x) => x.id === id)!;
          return { employeeId: id, name: `${e.firstName} ${e.lastName}` };
        })
      : undefined;
    this.pending.push({ index, kind, name, reason, ...(candidates ? { candidates } : {}), data });
  }

  private createEmployee(firstName: string, lastName: string, extra: EmployeeData = {}): SnapEmployee {
    const id = randomUUID();
    const data = { ...extra, firstName, lastName, externalSource: 'wfirma' as const };
    this.ops.push({ op: 'createEmployee', id, data });
    const e: SnapEmployee = {
      id, pesel: null, dateOfBirth: null, email: null, phone: null, bankAccount: null, taxOffice: null, street: null,
      zip: null, city: null, ...data,
    };
    this.s.employees.push(e);
    return e;
  }

  /** The admin chose "create" for this name: a namesake of existing cards is a new person. */
  private explicitCreate(name: string): boolean {
    return this.opts.allowCreate?.(normalizeName(name)) ?? false;
  }

  /** Person for a contract/payroll row ("Surname Firstname"): assigned, matched, created or held. */
  private person(index: number, kind: HrFileKind, name: string, data: ContractRow | PayrollRow): string | null {
    const assigned = this.opts.assign?.get(index);
    if (assigned) return assigned;
    const m = matchByName(name, this.s.employees);
    if (m.kind === 'one') return m.employeeId;
    if (m.kind === 'many' && !this.explicitCreate(name)) {
      this.hold(index, kind, name, 'ambiguous', data, m.employeeIds);
      return null;
    }
    if (!this.allowCreate(normalizeName(name))) {
      this.hold(index, kind, name, 'unknown_person', data);
      return null;
    }
    const words = name.trim().split(/\s+/);
    const lastName = words[0];
    const firstName = words.slice(1).join(' ') || words[0];
    this.summary.cardsCreated++;
    return this.createEmployee(firstName, lastName).id;
  }

  employee(index: number, r: EmployeeRow) {
    const name = `${r.firstName} ${r.lastName}`;
    const held: HeldEmployeeData = {
      firstName: r.firstName, lastName: r.lastName, hasPesel: !!r.pesel, dateOfBirth: r.dateOfBirth, email: r.email,
      phone: r.phone, taxOffice: r.taxOffice, street: r.street, zip: r.zip, city: r.city,
    };
    let target: SnapEmployee | undefined;
    const assigned = this.opts.assign?.get(index);
    if (assigned) target = this.s.employees.find((e) => e.id === assigned);
    if (!target && r.pesel) target = this.s.employees.find((e) => e.pesel === r.pesel);
    if (!target) {
      const m = matchByName(name, this.s.employees.filter((e) => !e.pesel || !r.pesel));
      if (m.kind === 'many' && !this.explicitCreate(name)) return this.hold(index, 'employees', name, 'ambiguous', held, m.employeeIds);
      if (m.kind === 'one') target = this.s.employees.find((e) => e.id === m.employeeId);
    }
    const fields: EmployeeData = {
      pesel: r.pesel, dateOfBirth: r.dateOfBirth, email: r.email, phone: r.phone, bankAccount: r.bankAccount,
      taxOffice: r.taxOffice, street: r.street, zip: r.zip, city: r.city,
    };
    if (!target) {
      if (!this.allowCreate(normalizeName(name))) return this.hold(index, 'employees', name, 'unknown_person', held);
      const present = Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null)) as EmployeeData;
      this.summary.created++;
      this.createEmployee(r.firstName, r.lastName, present);
      return;
    }
    const data: EmployeeData = {};
    for (const [k, v] of Object.entries(fields) as [keyof EmployeeData, unknown][]) {
      if (v == null) continue;
      const cur = target[k as keyof SnapEmployee];
      const same = v instanceof Date ? sameDate(v, cur as Date | null) : v === cur;
      if (!same) (data as Record<string, unknown>)[k] = v;
    }
    if (target.externalSource !== 'wfirma') data.externalSource = 'wfirma';
    if (Object.keys(data).length === 0) {
      this.summary.unchanged++;
      return;
    }
    this.ops.push({ op: 'updateEmployee', id: target.id, data });
    Object.assign(target, data);
    if (Object.keys(data).some((k) => k !== 'externalSource')) this.summary.updated++;
    else this.summary.unchanged++;
  }

  /** Contract by wFirma number, else link the single numberless active manual contract of the type, else create. */
  private resolveContract(
    employeeId: string,
    number: string,
    type: PaymentType,
    values: { from: Date | null; to: Date | null; gross: number; net: number | null },
  ): { contract: SnapContract; created: boolean; linked: boolean } {
    const found = this.s.contracts.find((c) => c.employeeId === employeeId && c.externalNumber === number);
    if (found) return { contract: found, created: false, linked: false };
    const manual = this.s.contracts.filter(
      (c) => c.employeeId === employeeId && c.type === type && c.source === 'manual' && !c.externalNumber && c.status === 'active',
    );
    if (manual.length === 1) {
      const c = manual[0];
      this.ops.push({ op: 'updateContract', id: c.id, data: { externalNumber: number, source: 'wfirma' } });
      Object.assign(c, { externalNumber: number, source: 'wfirma' });
      this.summary.linkedContracts++;
      return { contract: c, created: false, linked: true };
    }
    const id = randomUUID();
    const data = {
      employeeId, type, status: contractStatus(values.from, values.to, this.opts.today),
      startDate: values.from ?? this.opts.today, endDate: values.to, baseSalaryGross: values.gross, agreedNet: values.net,
      externalNumber: number, source: 'wfirma' as const, pit2Filed: false as const,
    };
    this.ops.push({ op: 'createContract', id, data });
    const c: SnapContract = { id, ...data };
    this.s.contracts.push(c);
    return { contract: c, created: true, linked: false };
  }

  contract(index: number, r: ContractRow) {
    const type = contractTypeFromLabel(r.kindLabel);
    if (!type) return this.skip('unsupported_contract_type');
    const employeeId = this.person(index, 'contracts', r.person, r);
    if (!employeeId) return;
    const values = { from: r.from, to: r.to, gross: r.gross ?? 0, net: r.net };
    const { contract, created, linked } = this.resolveContract(employeeId, r.number, type, values);
    if (created) {
      this.summary.created++;
      return;
    }
    const status = contractStatus(r.from, r.to, this.opts.today);
    const data: Partial<SnapContract> = {};
    if (r.from && !sameDate(r.from, contract.startDate)) data.startDate = r.from;
    if (!sameDate(r.to, contract.endDate)) data.endDate = r.to;
    if (r.gross != null && !sameNum(r.gross, contract.baseSalaryGross)) data.baseSalaryGross = r.gross;
    if (r.net != null && !sameNum(r.net, contract.agreedNet)) data.agreedNet = r.net;
    if (status !== contract.status) data.status = status;
    if (Object.keys(data).length === 0) {
      if (!linked) this.summary.unchanged++;
      return;
    }
    this.ops.push({ op: 'updateContract', id: contract.id, data });
    Object.assign(contract, data);
    this.summary.updated++;
  }

  skipDuplicateWithoutList() {
    this.skip('duplicate_without_list');
  }

  payroll(index: number, r: PayrollRow) {
    if (!r.period) return this.skip('no_period');
    const period = r.period;
    const board = /^OZ\b/i.test(r.contractNumber);
    // Only a board appointment ("OZ n/yyyy") can be created from a payroll row; others need the Umowy export.
    // Checked before the person so a payroll file imported first creates no empty cards.
    if (!board && !this.s.contracts.some((c) => c.externalNumber === r.contractNumber)) {
      return this.skip('unknown_contract_type');
    }
    const employeeId = this.person(index, 'payroll', r.person, r);
    if (!employeeId) return;

    let contract = this.s.contracts.find((c) => c.employeeId === employeeId && c.externalNumber === r.contractNumber);
    if (!contract) {
      if (!board) return this.skip('unknown_contract_type');
      // Open-ended: a board appointment does not end with the month of its first payroll row.
      const { start } = monthBounds(period);
      contract = this.resolveContract(employeeId, r.contractNumber, 'board_resolution', {
        from: start, to: null, gross: r.gross, net: null,
      }).contract;
    }
    const contractId = contract.id;
    this.periods.add(period);

    // wFirma wins: our calculated records of this person and month go.
    const calculated = this.s.payrolls.filter(
      (p) => p.employeeId === employeeId && p.period === period && p.source === 'calculated',
    );
    if (calculated.length) {
      const ids = calculated.map((p) => p.id);
      this.ops.push({ op: 'deletePayroll', ids });
      this.s.payrolls = this.s.payrolls.filter((p) => !ids.includes(p.id));
      this.summary.replacedCalculated += ids.length;
    }

    const paidNow = r.remaining === 0 && (r.paid ?? 0) > 0;
    const amounts: Partial<SnapPayroll> = {
      grossAmount: r.gross,
      netAmount: r.net,
      totalEmployerCost: r.cost,
      bonuses: r.bonus ?? 0,
      // A column missing from the file never erases a known figure.
      ...(r.tax != null ? { incomeTax: r.tax } : {}),
      ...(r.zusEmployee != null ? { zusEmployeeTotal: r.zusEmployee } : {}),
      ...(r.zusEmployer != null ? { zusEmployerTotal: r.zusEmployer } : {}),
    };
    const existing = this.s.payrolls.find(
      (p) => p.employeeId === employeeId && p.contractId === contractId && p.period === period && p.externalList === r.list,
    );

    if (!existing) {
      const id = randomUUID();
      const data: Omit<SnapPayroll, 'id'> = {
        employeeId, contractId, period, source: 'wfirma', externalList: r.list,
        grossAmount: r.gross, netAmount: r.net, totalEmployerCost: r.cost, bonuses: r.bonus ?? 0,
        incomeTax: r.tax, zusEmployeeTotal: r.zusEmployee, zusEmployerTotal: r.zusEmployer,
        paidAmount: r.paid, remainingAmount: r.remaining, paidAt: paidNow ? (r.paidDate ?? this.opts.today) : null,
      };
      this.ops.push({ op: 'createPayroll', id, data });
      this.s.payrolls.push({ id, ...data });
      this.summary.created++;
      return;
    }

    const data: Partial<SnapPayroll> = {};
    for (const [k, v] of Object.entries(amounts) as [keyof SnapPayroll, number][]) {
      if (!sameNum(v, existing[k] as number | null)) (data as Record<string, unknown>)[k] = v;
    }
    const changed = Object.keys(data).length > 0;
    const before: PayrollChange['before'] = {};
    const after: PayrollChange['after'] = {};
    for (const [k, field] of CHANGE_FIELDS) {
      // A figure first filled in by a file with more columns is not an overwrite.
      if (!(k in data) || existing[k] == null) continue;
      before[field] = existing[k] as number | null;
      after[field] = (data as Record<string, number | null>)[k];
    }
    if (Object.keys(after).length) {
      this.changes.push({ payrollRecordId: existing.id, employeeId, period, before, after });
    }
    // The paid mark is only ever set by an import, never cleared; paid fields are not "changes".
    if (paidNow && existing.paidAt == null) {
      Object.assign(data, { paidAt: r.paidDate ?? this.opts.today, paidAmount: r.paid, remainingAmount: r.remaining });
    }
    if (Object.keys(data).length) {
      this.ops.push({ op: 'updatePayroll', id: existing.id, data });
      Object.assign(existing, data);
    }
    if (changed) this.summary.updated++;
    else this.summary.unchanged++;
  }
}

export function planImport(parsed: ParsedHrFile, snapshot: ScopeSnapshot, opts: PlanOptions): ImportPlan {
  const p = new Planner(snapshot, opts);
  const idx = (i: number) => opts.indexes?.[i] ?? i;
  if (parsed.kind === 'employees') parsed.rows.forEach((r, i) => p.employee(idx(i), r));
  else if (parsed.kind === 'contracts') parsed.rows.forEach((r, i) => p.contract(idx(i), r));
  else {
    // Without a list number two rows of one person, contract and month cannot be told apart: all of them are
    // held back (counted as skipped), never merged and never "first wins", which would depend on row order.
    const key = (r: PayrollRow) => `${r.person.trim().toLowerCase()}|${r.contractNumber}|${r.period}`;
    const unlisted = new Map<string, number>();
    for (const r of parsed.rows) if (r.list === '') unlisted.set(key(r), (unlisted.get(key(r)) ?? 0) + 1);
    parsed.rows.forEach((r, i) => {
      if (r.list === '' && (unlisted.get(key(r)) ?? 0) > 1) p.skipDuplicateWithoutList();
      else p.payroll(idx(i), r);
    });
  }
  const plan = p.result();
  // A column that is there but empty in a row is missing for that row too.
  if (parsed.kind === 'payroll') {
    plan.summary.missingTaxZus = !parsed.hasTax || !parsed.hasZus || parsed.rows.some((r) => r.tax == null || r.zusEmployee == null);
  }
  return plan;
}

export { monthBounds, sameNum };
