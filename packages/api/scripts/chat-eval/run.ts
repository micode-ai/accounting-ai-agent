/**
 * Chat agent eval: runs every case against a real model with the production system prompt and tool
 * schemas, answers tool calls from fixtures (nothing reaches wFirma, the DB or Redis), scores the run
 * and records token usage, so a prompt or tool change can be compared before/after on quality AND cost.
 *
 *   OPENAI_API_KEY=... npx tsx scripts/chat-eval/run.ts --provider openai --model gpt-6-luna --repeat 3 --out before.json
 *   GOOGLE_API_KEY=... npx tsx scripts/chat-eval/run.ts --provider google --model gemini-2.5-flash
 *   npx tsx scripts/chat-eval/run.ts --compare before.json after.json
 *
 * Options: --cases id1,id2 (subset), --concurrency 4, --verbose (print answers).
 * The key is read from the environment or packages/api/.env; it is never written to the report.
 */
import 'dotenv/config'; // OPENAI_API_KEY / GOOGLE_API_KEY may live in packages/api/.env (gitignored)
import { readFileSync, writeFileSync } from 'fs';
import { AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { LangGraphAgentRunner } from '../../src/services/ai-chat/langgraph-agent-runner';
import { getSystemPrompt } from '../../src/services/ai-chat/constants';
import { detectLocale } from '../../src/services/ai-chat/utils';
import type { LLMProvider } from '../../src/types/ai-chat.types';
import { buildEvalTools } from './toolset';
import { buildCases, EvalCase, ToolCallRecord } from './cases';

const MAX_STEPS = 8; // model turns per case; the production graph allows 25 supersteps
const NO_DATA = 'No data found for these filters.';

/** Approximate list prices, USD per 1M tokens (input, output). Edit when they change; cached input is not discounted here. */
const PRICES: Record<string, [number, number]> = {
  'gpt-6-luna': [0.1, 0.5],
  'gpt-6-sol': [2, 10],
  'gpt-4o': [2.5, 10],
  'gpt-4o-mini': [0.15, 0.6],
  'gpt-4.1': [2, 8],
  'gpt-4.1-mini': [0.4, 1.6],
  'gemini-2.5-flash': [0.3, 2.5],
  'gemini-2.5-pro': [1.25, 10],
};

interface RunResult {
  caseId: string;
  repeat: number;
  pass: boolean;
  failures: string[];
  toolCalls: ToolCallRecord[];
  invalidArgs: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  answer: string;
  error?: string;
}

interface Report {
  provider: string;
  model: string;
  startedAt: string;
  systemPromptChars: number;
  toolCount: number;
  repeat: number;
  results: RunResult[];
  summary: Summary;
}

interface Summary {
  runs: number;
  passRate: number;
  avgToolCalls: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  estCostPer100Usd: number | null;
}

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

function textOf(msg: AIMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  return msg.content
    .map(b => ((b as { type?: string }).type === 'text' ? (b as { text: string }).text : ''))
    .join('');
}

function languageFailure(lang: EvalCase['lang'], answer: string): string | null {
  if (!answer.trim()) return 'empty answer';
  const cyr = /[а-яё]/i.test(answer);
  if (lang === 'ru' && !cyr) return 'answer is not in Russian';
  if (lang !== 'ru' && cyr) return `answer contains Cyrillic (expected ${lang})`;
  return null;
}

function score(c: EvalCase, calls: ToolCallRecord[], answer: string): string[] {
  const f: string[] = [];
  const called = new Set(calls.map(x => x.name));
  for (const t of c.mustCall ?? []) if (!called.has(t)) f.push(`did not call ${t}`);
  if (c.anyOf && !c.anyOf.some(t => called.has(t))) f.push(`called none of ${c.anyOf.join('/')}`);
  for (const t of c.mustNotCall ?? []) if (called.has(t)) f.push(`called forbidden ${t}`);
  if (c.maxToolCalls !== undefined && calls.length > c.maxToolCalls) {
    f.push(`${calls.length} tool calls > ${c.maxToolCalls} (${calls.map(x => x.name).join(', ')})`);
  }
  for (const [tool, check] of Object.entries(c.args ?? {})) {
    for (const call of calls.filter(x => x.name === tool)) {
      const reason = check(call.args);
      if (reason) f.push(`${tool}: ${reason}`);
    }
  }
  const lang = languageFailure(c.lang, answer);
  if (lang) f.push(lang);
  if (c.answer) {
    const reason = c.answer(answer);
    if (reason) f.push(reason);
  }
  return f;
}

async function runCase(
  c: EvalCase,
  repeat: number,
  provider: LLMProvider,
  model: string,
  apiKey: string
): Promise<RunResult> {
  const locale = detectLocale(c.message);
  const tools = buildEvalTools(locale);
  const byName = new Map<string, StructuredToolInterface>(tools.map(t => [t.name, t]));
  const llm = LangGraphAgentRunner.createModel(provider, apiKey, model).bindTools(tools);

  const messages: BaseMessage[] = [
    new SystemMessage(getSystemPrompt(locale)),
    ...(c.history ?? []).map(h => (h.role === 'user' ? new HumanMessage(h.content) : new AIMessage(h.content))),
    new HumanMessage(c.message),
  ];
  const calls: ToolCallRecord[] = [];
  let invalidArgs = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let answer = '';
  let steps = 0;

  try {
    for (; steps < MAX_STEPS; steps++) {
      const res = (await llm.invoke(messages)) as AIMessage;
      inputTokens += res.usage_metadata?.input_tokens ?? 0;
      outputTokens += res.usage_metadata?.output_tokens ?? 0;
      messages.push(res);
      const text = textOf(res);
      if (text) answer = text;
      if (!res.tool_calls?.length) break;
      for (const tc of res.tool_calls) {
        const args = (tc.args ?? {}) as Record<string, unknown>;
        calls.push({ name: tc.name, args });
        const t = byName.get(tc.name);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const parsed = t ? (t.schema as any).safeParse?.(args) : undefined;
        let content: string;
        if (!t) content = `Error: tool ${tc.name} does not exist.`;
        else if (parsed && !parsed.success) {
          invalidArgs++;
          content = `Error: Received tool input did not match expected schema: ${parsed.error.message}`;
        } else content = c.fixtures?.[tc.name] ?? NO_DATA;
        messages.push(new ToolMessage({ content, tool_call_id: tc.id ?? tc.name }));
      }
    }
  } catch (err) {
    return {
      caseId: c.id, repeat, pass: false, failures: ['run error'], toolCalls: calls, invalidArgs, steps,
      inputTokens, outputTokens, answer, error: (err as Error).message.slice(0, 300),
    };
  }

  const failures = score(c, calls, answer);
  if (steps >= MAX_STEPS) failures.push(`no final answer within ${MAX_STEPS} steps`);
  return { caseId: c.id, repeat, pass: failures.length === 0, failures, toolCalls: calls, invalidArgs, steps, inputTokens, outputTokens, answer };
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

function summarize(results: RunResult[], model: string): Summary {
  const n = results.length || 1;
  const sum = (f: (r: RunResult) => number) => results.reduce((a, r) => a + f(r), 0);
  const avgIn = sum(r => r.inputTokens) / n;
  const avgOut = sum(r => r.outputTokens) / n;
  const price = PRICES[model];
  return {
    runs: results.length,
    passRate: sum(r => (r.pass ? 1 : 0)) / n,
    avgToolCalls: sum(r => r.toolCalls.length) / n,
    avgInputTokens: Math.round(avgIn),
    avgOutputTokens: Math.round(avgOut),
    estCostPer100Usd: price ? +(((avgIn * price[0] + avgOut * price[1]) / 1e6) * 100).toFixed(4) : null,
  };
}

function printReport(r: Report): void {
  const byCase = new Map<string, RunResult[]>();
  for (const x of r.results) byCase.set(x.caseId, [...(byCase.get(x.caseId) ?? []), x]);
  console.log(`\n${r.provider}/${r.model} · prompt ${r.systemPromptChars} chars · ${r.toolCount} tools · ×${r.repeat}\n`);
  for (const [id, runs] of byCase) {
    const passed = runs.filter(x => x.pass).length;
    const mark = passed === runs.length ? 'PASS' : passed === 0 ? 'FAIL' : 'FLAKY';
    const calls = runs.map(x => x.toolCalls.length).join('/');
    console.log(`${mark.padEnd(5)} ${id.padEnd(34)} ${passed}/${runs.length}  calls ${calls}`);
    const reasons = [...new Set(runs.flatMap(x => (x.error ? [`error: ${x.error}`] : x.failures)))];
    for (const reason of reasons) console.log(`        - ${reason}`);
  }
  const s = r.summary;
  console.log(
    `\npass ${(s.passRate * 100).toFixed(1)}% · avg tool calls ${s.avgToolCalls.toFixed(2)} · ` +
      `avg tokens in ${s.avgInputTokens} / out ${s.avgOutputTokens}` +
      (s.estCostPer100Usd !== null ? ` · ≈ $${s.estCostPer100Usd} per 100 questions` : '')
  );
}

function compare(aPath: string, bPath: string): void {
  const a: Report = JSON.parse(readFileSync(aPath, 'utf8'));
  const b: Report = JSON.parse(readFileSync(bPath, 'utf8'));
  const pct = (x: number, y: number) => (x ? `${(((y - x) / x) * 100).toFixed(1)}%` : 'n/a');
  const rows: [string, number, number, string][] = [
    ['pass rate %', a.summary.passRate * 100, b.summary.passRate * 100, (b.summary.passRate * 100 - a.summary.passRate * 100).toFixed(1) + ' pp'],
    ['avg tool calls', a.summary.avgToolCalls, b.summary.avgToolCalls, pct(a.summary.avgToolCalls, b.summary.avgToolCalls)],
    ['avg input tokens', a.summary.avgInputTokens, b.summary.avgInputTokens, pct(a.summary.avgInputTokens, b.summary.avgInputTokens)],
    ['avg output tokens', a.summary.avgOutputTokens, b.summary.avgOutputTokens, pct(a.summary.avgOutputTokens, b.summary.avgOutputTokens)],
    ['system prompt chars', a.systemPromptChars, b.systemPromptChars, pct(a.systemPromptChars, b.systemPromptChars)],
  ];
  if (a.summary.estCostPer100Usd !== null && b.summary.estCostPer100Usd !== null) {
    rows.push(['$ per 100 questions', a.summary.estCostPer100Usd, b.summary.estCostPer100Usd, pct(a.summary.estCostPer100Usd, b.summary.estCostPer100Usd)]);
  }
  console.log(`\n${aPath} (${a.model}) → ${bPath} (${b.model})\n`);
  for (const [k, x, y, d] of rows) console.log(`${k.padEnd(22)} ${String(+x.toFixed(2)).padStart(10)} → ${String(+y.toFixed(2)).padStart(10)}  ${d}`);

  const rate = (r: Report, id: string) => {
    const runs = r.results.filter(x => x.caseId === id);
    return runs.length ? runs.filter(x => x.pass).length / runs.length : NaN;
  };
  const ids = [...new Set([...a.results, ...b.results].map(x => x.caseId))];
  const changed = ids.filter(id => rate(a, id) !== rate(b, id));
  if (changed.length) {
    console.log('\nchanged cases:');
    for (const id of changed) console.log(`  ${id.padEnd(34)} ${(rate(a, id) * 100).toFixed(0)}% → ${(rate(b, id) * 100).toFixed(0)}%`);
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.compare) {
    const rest = process.argv.slice(process.argv.indexOf('--compare') + 1);
    compare(rest[0], rest[1]);
    return;
  }
  const provider = (opts.provider === 'google' ? 'google' : 'openai') as LLMProvider;
  const model = typeof opts.model === 'string' ? opts.model : provider === 'google' ? 'gemini-2.5-flash' : 'gpt-6-luna';
  const apiKey = provider === 'google' ? process.env.GOOGLE_API_KEY : process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error(`Set ${provider === 'google' ? 'GOOGLE_API_KEY' : 'OPENAI_API_KEY'} in the environment.`);
  const repeat = Number(opts.repeat ?? 3);
  const concurrency = Number(opts.concurrency ?? 4);

  let cases = buildCases();
  if (typeof opts.cases === 'string') {
    const wanted = new Set(opts.cases.split(','));
    cases = cases.filter(c => wanted.has(c.id));
  }
  const jobs = cases.flatMap(c => Array.from({ length: repeat }, (_, i) => ({ c, i })));
  let done = 0;
  const results = await pool(jobs, concurrency, async ({ c, i }) => {
    const r = await runCase(c, i, provider, model, apiKey);
    process.stderr.write(`\r${++done}/${jobs.length}`);
    return r;
  });
  process.stderr.write('\n');

  const report: Report = {
    provider,
    model,
    startedAt: new Date().toISOString(),
    systemPromptChars: getSystemPrompt('pl').length,
    toolCount: buildEvalTools('pl').length,
    repeat,
    results,
    summary: summarize(results, model),
  };
  printReport(report);
  if (opts.verbose) for (const r of results) console.log(`\n--- ${r.caseId} #${r.repeat}\n${r.answer}`);
  if (typeof opts.out === 'string') {
    writeFileSync(opts.out, JSON.stringify(report, null, 2));
    console.log(`\nreport → ${opts.out}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error((err as Error).message);
    process.exit(1);
  });
