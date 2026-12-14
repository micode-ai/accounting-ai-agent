import { formatChecksForChat, formatChecksNotification, shortName, checkLabel } from '../text';
import type { HrCheckItem, HrCheckType } from '../types';
import type { HrChecksResult } from '../hr-checks.service';

const item = (p: Partial<HrCheckItem>): HrCheckItem => ({
  key: 'k', type: 'reconciliation', severity: 'normal', employeeId: 'e1', employeeName: 'Anna Testowa',
  contractId: 'c1', period: '2026-11', importId: null, payrollRecordId: null, ...p,
});
const result = (items: HrCheckItem[]): HrChecksResult => ({ items, counts: { urgent: 0, normal: items.length }, muted: [] });
const TYPES: HrCheckType[] = ['reconciliation', 'missing_month', 'unknown_person', 'gross_jump', 'unpaid', 'unpaid_stale', 'reimport_changed'];

describe('check text', () => {
  it('chat text has no amounts', () => {
    const text = formatChecksForChat(result([
      item({ mismatches: [{ field: 'tax', wfirma: 300, ours: 301.5 }] }),
      item({ key: 'k2', type: 'gross_jump', grossPrev: 5000, grossNow: 6100 }),
    ]), 'en');
    expect(text).toContain('Anna Testowa');
    expect(text).toContain('2026-11');
    expect(text).not.toMatch(/300|301|5000|6100/);
  });

  it('chat text when nothing to check', () => {
    expect(formatChecksForChat(result([]), 'en').length).toBeGreaterThan(0);
    expect(formatChecksForChat(result([]), 'en')).not.toContain('undefined');
  });

  it('notification uses short names and no amounts', () => {
    const n = formatChecksNotification([
      item({ type: 'unpaid', severity: 'urgent', list: '1/11/2026' }),
      item({ type: 'unpaid_stale', employeeId: null, employeeName: null, rows: 3 }),
    ], 'pl');
    expect(n.title).toContain('2');
    expect(n.body).toContain('Anna T.');
    expect(n.body).not.toContain('Testowa');
    expect(n.body.replace(/2026-11/g, '')).not.toMatch(/\d{3,}/); // the label may say "by the 10th"; no amounts
  });

  it('short name', () => {
    expect(shortName('Anna Testowa')).toBe('Anna T.');
    expect(shortName('Anna')).toBe('Anna');
  });

  it('all types have labels in pl en ru', () => {
    for (const locale of ['pl', 'en', 'ru'] as const) {
      for (const t of TYPES) {
        const label = checkLabel(t, locale);
        expect(label).toBeTruthy();
        expect(label).not.toBe(t);
      }
    }
  });

  it('notification body is capped with a count of the rest', () => {
    const many = Array.from({ length: 60 }, (_, k) => item({ key: `k${k}`, type: 'unpaid', severity: 'urgent', employeeName: 'Анна Тестова' }));
    const n = formatChecksNotification(many, 'ru');
    expect(n.title).toContain('60');
    expect(n.body.split('\n')).toHaveLength(9);
    expect(n.body).toContain('52');
    expect(Buffer.byteLength(n.title + n.body, 'utf8')).toBeLessThan(2000);
  });
});
