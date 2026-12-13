import { getHRTranslations, type Locale } from '../../../i18n';
import type { ImportSummary, PendingRow } from './planner';
import type { ImportResult } from './hr-import.service';
import type { HrFileKind } from './types';

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

function summaryLines(summary: ImportSummary, locale: Locale): string[] {
  const t = getHRTranslations(locale).import;
  const lines: string[] = [];
  const count = (key: 'created' | 'cardsCreated' | 'updated' | 'unchanged' | 'replacedCalculated' | 'linkedContracts') => {
    if (summary[key] > 0) lines.push(`- ${fill(t[key], { n: summary[key] })}`);
  };
  count('created');
  count('cardsCreated');
  count('updated');
  count('unchanged');
  count('replacedCalculated');
  count('linkedContracts');
  for (const s of summary.skipped) {
    const reason = t[`reason_${s.reason}` as keyof typeof t] ?? s.reason;
    lines.push(`- ${fill(t.skipped, { n: s.count })} (${reason})`);
  }
  return lines;
}

function pendingLines(pending: PendingRow[], locale: Locale): string[] {
  const t = getHRTranslations(locale).import;
  return pending.map((p) =>
    p.reason === 'ambiguous'
      ? `- ${fill(t.heldAmbiguous, {
          index: p.index,
          name: p.name,
          candidates: (p.candidates ?? []).map((c) => `${c.name} (\`${c.employeeId}\`)`).join(', '),
        })}`
      : `- ${fill(t.heldUnknown, { index: p.index, name: p.name })}`,
  );
}

const kindLabel = (kind: HrFileKind, locale: Locale) => {
  const t = getHRTranslations(locale).import;
  return t[`kind_${kind}` as keyof typeof t];
};

/** Markdown answer after an import or a confirmation (chat, Telegram). */
export function formatImportResult(result: ImportResult, locale: Locale): string {
  const t = getHRTranslations(locale).import;
  const out = [`## ${t.title}: ${kindLabel(result.kind, locale)}`, '', ...summaryLines(result.summary, locale)];
  if (result.pending.length) {
    out.push('', `**${fill(t.held, { n: result.pending.length })}**`, ...pendingLines(result.pending, locale));
    out.push('', fill(t.heldHint, { id: result.importId }));
  }
  if (result.summary.missingTaxZus) out.push('', `> ${t.missingTaxZus}`);
  return out.join('\n');
}

export interface ImportListItem {
  id: string;
  kind: HrFileKind;
  status: 'applied' | 'needs_confirmation';
  fileName: string | null;
  summary: ImportSummary;
  pending: PendingRow[];
  createdAt: Date;
}

export function formatImportList(items: ImportListItem[], locale: Locale): string {
  const t = getHRTranslations(locale).import;
  if (!items.length) return t.noImports;
  const out = [`## ${t.listTitle}`];
  for (const i of items) {
    const status = i.status === 'applied' ? t.statusApplied : t.statusPending;
    out.push(
      '',
      `**${i.createdAt.toISOString().slice(0, 10)}** — ${kindLabel(i.kind, locale)}${i.fileName ? ` (${i.fileName})` : ''} — ${status} — \`${i.id}\``,
      ...summaryLines(i.summary, locale),
    );
    if (i.pending.length) out.push(`**${fill(t.held, { n: i.pending.length })}**`, ...pendingLines(i.pending, locale));
  }
  return out.join('\n');
}
