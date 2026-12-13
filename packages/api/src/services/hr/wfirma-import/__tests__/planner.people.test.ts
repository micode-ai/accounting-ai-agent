import { planImport } from '../planner';
import type { EmployeeRow, ContractRow } from '../types';
import { emp, con, snap, TODAY } from '../test-helpers/snapshot';

const row = (o: Partial<EmployeeRow> = {}): EmployeeRow => ({
  firstName: 'Jan', lastName: 'Kowalski', pesel: '44051401359', dateOfBirth: null, email: 'jan@example.com',
  phone: null, bankAccount: 'PL61109010140000071219812874', taxOffice: null, street: null, zip: null, city: 'Warszawa',
  ...o,
});
const crow = (o: Partial<ContractRow> = {}): ContractRow => ({
  number: 'OZ 21/2026', person: 'Kowalski Jan', kindLabel: 'umowa organu zarządzającego',
  from: new Date(Date.UTC(2026, 11, 1)), to: new Date(Date.UTC(2026, 11, 31)), net: 5500, gross: 6924.18, cost: 6924.18,
  ...o,
});
const opts = { today: TODAY };

describe('planImport — employees', () => {
  it('first import creates cards with externalSource wfirma', () => {
    const plan = planImport({ kind: 'employees', rows: [row()] }, snap(), opts);
    expect(plan.summary.created).toBe(1);
    const op = plan.ops.find((o) => o.op === 'createEmployee');
    expect(op).toMatchObject({ op: 'createEmployee', data: { firstName: 'Jan', lastName: 'Kowalski', pesel: '44051401359', externalSource: 'wfirma' } });
    expect(plan.pending).toEqual([]);
  });

  it('second import updates a card matched by PESEL without erasing fields missing in the file', () => {
    const s = snap({ employees: [emp({ phone: '+48 600 000 000', city: 'Kraków' })] });
    const plan = planImport({ kind: 'employees', rows: [row({ phone: null })] }, s, opts);
    const op = plan.ops.find((o) => o.op === 'updateEmployee');
    expect(op).toMatchObject({ op: 'updateEmployee', id: 'e1' });
    expect((op as any).data).toMatchObject({ city: 'Warszawa', email: 'jan@example.com' });
    expect((op as any).data).not.toHaveProperty('phone');
    expect(plan.summary.updated).toBe(1);
  });

  it('an identical row is unchanged and produces no operation', () => {
    const s = snap({ employees: [emp({ email: 'jan@example.com', city: 'Warszawa', bankAccount: 'PL61109010140000071219812874' })] });
    const plan = planImport({ kind: 'employees', rows: [row()] }, s, opts);
    expect(plan.ops).toEqual([]);
    expect(plan.summary.unchanged).toBe(1);
  });

  it('second import holds an unknown person as needs_confirmation and pending has no PESEL or bank account', () => {
    const s = snap({ employees: [emp({ id: 'e9', firstName: 'Anna', lastName: 'Nowak', pesel: '02070803628' })] });
    const plan = planImport({ kind: 'employees', rows: [row()] }, s, opts);
    expect(plan.ops).toEqual([]);
    expect(plan.pending).toHaveLength(1);
    expect(plan.pending[0]).toMatchObject({ index: 0, kind: 'employees', name: 'Jan Kowalski', reason: 'unknown_person' });
    const json = JSON.stringify(plan.pending);
    expect(json).not.toContain('44051401359');
    expect(json).not.toContain('PL61109010140000071219812874');
    expect(plan.summary.held).toBe(1);
  });

  it('fills PESEL on a card created from payroll when exactly one name matches', () => {
    const s = snap({ employees: [emp({ pesel: null }), emp({ id: 'e2', firstName: 'Anna', lastName: 'Nowak', pesel: '02070803628' })] });
    const plan = planImport({ kind: 'employees', rows: [row()] }, s, opts);
    expect(plan.ops[0]).toMatchObject({ op: 'updateEmployee', id: 'e1', data: { pesel: '44051401359' } });
  });

  it('holds an employee row as ambiguous when two cards without PESEL share the name', () => {
    const s = snap({ employees: [emp({ pesel: null }), emp({ id: 'e2', pesel: null })] });
    const plan = planImport({ kind: 'employees', rows: [row()] }, s, opts);
    expect(plan.pending[0]).toMatchObject({ reason: 'ambiguous' });
    expect(plan.pending[0].candidates?.map((c) => c.employeeId)).toEqual(['e1', 'e2']);
  });
});

describe('planImport — contracts', () => {
  it('creates an imported contract with pit2Filed false and source wfirma', () => {
    const s = snap({ employees: [emp()] });
    const plan = planImport({ kind: 'contracts', rows: [crow()] }, s, opts);
    expect(plan.ops[0]).toMatchObject({
      op: 'createContract',
      data: {
        employeeId: 'e1', type: 'board_resolution', externalNumber: 'OZ 21/2026', source: 'wfirma', pit2Filed: false,
        baseSalaryGross: 6924.18, agreedNet: 5500, status: 'active',
      },
    });
    expect(plan.summary.created).toBe(1);
  });

  it('a contract that ended before today is terminated', () => {
    const s = snap({ employees: [emp()] });
    const plan = planImport({ kind: 'contracts', rows: [crow({ to: new Date(Date.UTC(2026, 10, 30)) })] }, s, opts);
    expect((plan.ops[0] as any).data.status).toBe('terminated');
  });

  it('attaches the number to the single active manual contract of the same type', () => {
    const s = snap({ employees: [emp()], contracts: [con({ id: 'm1', source: 'manual', externalNumber: null })] });
    const plan = planImport({ kind: 'contracts', rows: [crow()] }, s, opts);
    expect(plan.ops[0]).toMatchObject({ op: 'updateContract', id: 'm1', data: { externalNumber: 'OZ 21/2026', source: 'wfirma' } });
    expect(plan.summary.linkedContracts).toBe(1);
  });

  it('skips kontrakt menedżerski with reason unsupported_contract_type', () => {
    const s = snap({ employees: [emp()] });
    const plan = planImport({ kind: 'contracts', rows: [crow({ kindLabel: 'kontrakt menedżerski' })] }, s, opts);
    expect(plan.ops).toEqual([]);
    expect(plan.summary.skipped).toEqual([{ reason: 'unsupported_contract_type', count: 1 }]);
  });

  it('re-importing the same contracts reports unchanged and updates nothing', () => {
    const s = snap({ employees: [emp()], contracts: [con()] });
    const plan = planImport({ kind: 'contracts', rows: [crow()] }, s, opts);
    expect(plan.ops).toEqual([]);
    expect(plan.summary.unchanged).toBe(1);
  });

  it('first import creates the card for an unknown contract person; later imports hold it', () => {
    const first = planImport({ kind: 'contracts', rows: [crow(), crow({ number: 'OZ 20/2026' })] }, snap(), opts);
    expect(first.ops.filter((o) => o.op === 'createEmployee')).toHaveLength(1);
    expect(first.ops.filter((o) => o.op === 'createContract')).toHaveLength(2);
    expect(first.summary).toMatchObject({ created: 2, cardsCreated: 1 });

    const later = planImport({ kind: 'contracts', rows: [crow()] }, snap({ employees: [emp({ id: 'e9', firstName: 'Anna', lastName: 'Nowak' })] }), opts);
    expect(later.pending[0]).toMatchObject({ kind: 'contracts', reason: 'unknown_person', name: 'Kowalski Jan' });
  });
});
