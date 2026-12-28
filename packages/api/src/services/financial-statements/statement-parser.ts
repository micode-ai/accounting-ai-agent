import { parseStringPromise, processors } from 'xml2js';
import { labelFor } from './statement-labels';
import {
  KeyMetrics,
  ParsedStatement,
  RzisFormValue,
  StatementHeader,
  StatementLine,
  StatementParseError,
  StatementVariant,
} from './statement.types';

type XmlNode = any;

const ATTR_KEY = '$';
const TEXT_KEY = '_';
const AMOUNT_KEYS = ['KwotaA', 'KwotaB'];
const SKIPPED_CHILD_KEYS = new Set([...AMOUNT_KEYS, ATTR_KEY, TEXT_KEY]);

/** Which line code feeds each key metric. Absent metrics become null. */
type MetricsMap = Partial<Record<keyof KeyMetrics, string>>;
// Only micro-entity statements are accepted for now (see parseStatement), so one map is enough.
const MIKRO_METRICS: MetricsMap = { revenue: 'A', netResult: 'F', totalAssets: 'Aktywa', equity: 'Pasywa_A' };

export function normalizeNip(nip: string | null): string {
  return (nip ?? '').replace(/\D/g, '');
}

function asArray(value: XmlNode): XmlNode[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(node: XmlNode): string | null {
  if (node === undefined || node === null) return null;
  const first = Array.isArray(node) ? node[0] : node;
  if (typeof first === 'string') return first.trim();
  if (typeof first === 'object' && typeof first[TEXT_KEY] === 'string') return first[TEXT_KEY].trim();
  return null;
}

function childKeys(node: XmlNode): string[] {
  return node && typeof node === 'object' ? Object.keys(node).filter((k) => k !== ATTR_KEY && k !== TEXT_KEY) : [];
}

/** Depth-first search for the first element with the given local name. */
function findFirst(node: XmlNode, name: string): XmlNode | undefined {
  if (!node || typeof node !== 'object') return undefined;
  for (const item of asArray(node)) {
    if (!item || typeof item !== 'object') continue;
    for (const key of childKeys(item)) {
      if (key === name) return item[key];
    }
    for (const key of childKeys(item)) {
      const found = findFirst(item[key], name);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Collects every element with the given local name (never descends into matches). */
function findAll(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const item of asArray(node)) {
    if (!item || typeof item !== 'object') continue;
    for (const key of childKeys(item)) {
      if (key === name) out.push(...asArray(item[key]));
      else findAll(item[key], name, out);
    }
  }
  return out;
}

function unwrapRoot(parsed: XmlNode): { name: string; node: XmlNode } {
  let name = Object.keys(parsed)[0];
  let node = parsed[name];
  for (let depth = 0; depth < 4; depth++) {
    if (name === 'Signature') {
      const obj = asArray(node?.Object)[0];
      const next = childKeys(obj).find((k) => k === 'Dokument' || k.startsWith('Jednostka'));
      if (!next) break;
      name = next;
      node = asArray(obj[next])[0];
    } else if (name === 'Dokument') {
      const tresc = asArray(node?.TrescDokumentu)[0];
      const next = childKeys(tresc).find((k) => k.startsWith('Jednostka'));
      if (!next) break;
      name = next;
      node = asArray(tresc[next])[0];
    } else {
      break;
    }
  }
  return { name, node };
}

function detectVariant(rootName: string): StatementVariant | null {
  const match = /^Jednostka(Mikro|Mala|Inna)(WTysiacach|WZlotych)?$/.exec(rootName);
  if (!match) return null;
  return match[1] === 'Mikro' ? 'mikro' : match[1] === 'Mala' ? 'mala' : 'inna';
}

function toAmount(raw: XmlNode, multiplier: number): number | null {
  const text = textOf(raw);
  if (text === null || text === '') return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * multiplier * 100) / 100;
}

function buildLine(code: string, node: XmlNode, multiplier: number): StatementLine {
  const line: StatementLine = {
    code,
    label: labelFor(code),
    current: toAmount(node.KwotaA, multiplier),
    previous: toAmount(node.KwotaB, multiplier),
  };
  const children = collectChildren(node, multiplier);
  if (children.length > 0) line.children = children;
  return line;
}

function collectChildren(node: XmlNode, multiplier: number): StatementLine[] {
  const lines: StatementLine[] = [];
  for (const key of childKeys(node)) {
    if (SKIPPED_CHILD_KEYS.has(key)) continue;
    for (const child of asArray(node[key])) {
      if (child && typeof child === 'object' && AMOUNT_KEYS.some((k) => k in child)) {
        lines.push(buildLine(key, child, multiplier));
      }
    }
  }
  return lines;
}

function findLine(root: StatementLine | null, code: string): StatementLine | null {
  if (!root) return null;
  if (root.code === code) return root;
  for (const child of root.children ?? []) {
    const found = findLine(child, code);
    if (found) return found;
  }
  return null;
}

function extractMetrics(
  roots: Array<StatementLine | null>,
  side: 'current' | 'previous'
): KeyMetrics {
  const map = MIKRO_METRICS;
  const pick = (key: keyof KeyMetrics): number | null => {
    const code = map[key];
    if (!code) return null;
    for (const root of roots) {
      const line = findLine(root, code);
      if (line) return line[side];
    }
    return null;
  };
  return {
    revenue: pick('revenue'),
    operatingResult: pick('operatingResult'),
    grossResult: pick('grossResult'),
    netResult: pick('netResult'),
    totalAssets: pick('totalAssets'),
    equity: pick('equity'),
  };
}

function findSection(node: XmlNode, pattern: RegExp): { key: string; node: XmlNode } | null {
  const key = childKeys(node).find((k) => pattern.test(k));
  return key ? { key, node: asArray(node[key])[0] } : null;
}

function firstText(root: XmlNode, ...names: string[]): string | null {
  for (const name of names) {
    const text = textOf(findFirst(root, name));
    if (text) return text;
  }
  return null;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(ymd: string): boolean {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

function isValidPeriod(from: string, to: string): boolean {
  return YMD.test(from) && YMD.test(to) && isValidDate(from) && isValidDate(to) && from <= to;
}

export async function parseStatement(xml: string): Promise<ParsedStatement> {
  const source = xml.replace(/^\uFEFF/, '');
  if (/<!DOCTYPE/i.test(source)) throw new StatementParseError('invalid_xml', 'DOCTYPE is not allowed');

  let parsed: XmlNode;
  try {
    parsed = await parseStringPromise(source, {
      explicitArray: false,
      tagNameProcessors: [processors.stripPrefix],
      attrNameProcessors: [processors.stripPrefix],
    });
  } catch {
    throw new StatementParseError('invalid_xml', 'Could not parse XML');
  }
  if (!parsed || typeof parsed !== 'object') throw new StatementParseError('invalid_xml');

  const { name: rootName, node: root } = unwrapRoot(parsed);
  const variant = detectVariant(rootName);
  if (!variant || !root || typeof root !== 'object') {
    throw new StatementParseError('unsupported_format', `Unsupported root element: ${rootName}`);
  }

  if (variant !== 'mikro') {
    throw new StatementParseError('unsupported_format', `Unsupported variant: ${variant}`, variant);
  }

  const naglowek = asArray(root.Naglowek)[0];
  const periodFrom = textOf(findFirst(naglowek, 'OkresOd'));
  const periodTo = textOf(findFirst(naglowek, 'OkresDo'));
  if (!periodFrom || !periodTo || !isValidPeriod(periodFrom, periodTo)) throw new StatementParseError('missing_period');

  const kod = findFirst(naglowek, 'KodSprawozdania');
  const inThousands = rootName.endsWith('WTysiacach') || (textOf(kod) ?? '').includes('WTysiacach');
  const unitMultiplier: 1 | 1000 = inThousands ? 1000 : 1;

  const bilans = findSection(root, /^Bilans/);
  const rzis = findSection(root, /^RZiS/);

  let rzisForm: RzisFormValue = null;
  if (rzis?.key === 'RZiSPor') rzisForm = 'porownawczy';
  else if (rzis?.key === 'RZiSKalk') rzisForm = 'kalkulacyjny';

  const assetsNode = bilans && asArray(bilans.node.Aktywa)[0];
  const liabilitiesNode = bilans && asArray(bilans.node.Pasywa)[0];
  const balanceSheet =
    assetsNode && liabilitiesNode
      ? {
          assets: buildLine('Aktywa', assetsNode, unitMultiplier),
          liabilities: buildLine('Pasywa', liabilitiesNode, unitMultiplier),
        }
      : null;
  const incomeStatement: StatementLine | null = rzis
    ? {
        code: 'RZiS',
        label: 'Rachunek zysków i strat',
        current: null,
        previous: null,
        children: collectChildren(rzis.node, unitMultiplier),
      }
    : null;

  const roots = [balanceSheet?.assets ?? null, balanceSheet?.liabilities ?? null, incomeStatement];
  const metrics = extractMetrics(roots, 'current');
  const previousYearMetrics = extractMetrics(roots, 'previous');

  const warnings: string[] = [];
  if (metrics.netResult === null) warnings.push('net_result_not_found');
  if (balanceSheet) {
    const a = balanceSheet.assets;
    const p = balanceSheet.liabilities;
    const differs = (x: number | null, y: number | null) => x !== null && y !== null && Math.abs(x - y) > 0.01;
    if (differs(a.current, p.current) || differs(a.previous, p.previous)) warnings.push('balance_mismatch');
  }

  const header: StatementHeader = {
    periodFrom,
    periodTo,
    variant,
    rzisForm,
    unitMultiplier,
    schemaVersion: kod && !Array.isArray(kod) ? (kod[ATTR_KEY]?.wersjaSchemy ?? null) : null,
    companyName: firstText(findInformacjeOgolne(root), 'NazwaFirmy'),
    nip: firstText(findInformacjeOgolne(root), 'NIP', 'P_1C'),
    krs: firstText(findInformacjeOgolne(root), 'KRS', 'P_1D'),
  };

  const attachments = findAll(root, 'Plik')
    .map((plik) => textOf(plik?.Nazwa))
    .filter((n): n is string => !!n);

  return { header, balanceSheet, incomeStatement, metrics, previousYearMetrics, attachments, warnings };
}

function findInformacjeOgolne(root: XmlNode): XmlNode {
  const key = childKeys(root).find((k) => /^InformacjeOgolne/.test(k) || k === 'WprowadzenieDoSprawozdaniaFinansowego');
  return key ? root[key] : root;
}
