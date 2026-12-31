/**
 * Chat agent eval cases. Each case is one user message (optionally after a short history); the agent
 * runs with the real system prompt and tool set, every tool call is answered from `fixtures`
 * (or a neutral "no data" text), and the checks below score the run.
 *
 * Checks describe the behaviour we want, not the current prompt: a case may fail today on purpose
 * (e.g. relative periods while the prompt carries no date).
 */

export type Lang = 'pl' | 'ru' | 'en';

export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
}

/** Returns null when the check passes, otherwise the reason it failed. */
export type ArgsCheck = (args: Record<string, unknown>) => string | null;

export interface EvalCase {
  id: string;
  lang: Lang;
  message: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  /** Every tool listed here must be called at least once. */
  mustCall?: string[];
  /** At least one of these must be called. */
  anyOf?: string[];
  mustNotCall?: string[];
  /** Upper bound on tool calls in the whole run (0 = answer without tools). */
  maxToolCalls?: number;
  /** Checked against every call of that tool (a tool that was not called is not checked here). */
  args?: Record<string, ArgsCheck>;
  /** Checked against the final answer text. */
  answer?: (text: string) => string | null;
  /** Tool name → text the tool returns. */
  fixtures?: Record<string, string>;
}

// ---------- helpers ----------

/** Today's date in Warsaw, YYYY-MM-DD. */
export function warsawToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function monthRange(y: number, m: number): [string, string] {
  return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(lastDay(y, m))}`];
}

function relMonth(offset: number): [string, string] {
  const [y, m] = warsawToday().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return monthRange(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

const currentYear = () => Number(warsawToday().slice(0, 4));

function range(from: string, to: string | string[]): ArgsCheck {
  const tos = Array.isArray(to) ? to : [to];
  return a =>
    a.dateFrom === from && tos.includes(String(a.dateTo))
      ? null
      : `expected dateFrom=${from} dateTo=${tos.join('|')}, got ${a.dateFrom ?? '∅'}..${a.dateTo ?? '∅'}`;
}

function eq(field: string, expected: unknown): ArgsCheck {
  return a => (a[field] === expected ? null : `expected ${field}=${JSON.stringify(expected)}, got ${JSON.stringify(a[field])}`);
}

function all(...checks: ArgsCheck[]): ArgsCheck {
  return a => checks.map(c => c(a)).find(Boolean) ?? null;
}

/** Digits of the answer contain each of the given digit strings (format-agnostic number check). */
function hasNumbers(...nums: string[]): (t: string) => string | null {
  return t => {
    const digits = t.replace(/[^\d]/g, '');
    const missing = nums.filter(n => !digits.includes(n.replace(/[^\d]/g, '')));
    return missing.length ? `answer lacks ${missing.join(', ')}` : null;
  };
}

function contains(re: RegExp): (t: string) => string | null {
  return t => (re.test(t) ? null : `answer does not match ${re}`);
}

// ---------- fixtures ----------

const INVOICES = `Found 2 invoices:
| Number | Date | Client | Net | Gross | Status |
|---|---|---|---|---|---|
| FV 12/2026 | 2026-04-10 | Acme sp. z o.o. | 10 000,00 PLN | 12 300,00 PLN | paid |
| FV 13/2026 | 2026-04-28 | Beta S.A. | 4 000,00 PLN | 4 920,00 PLN | unpaid |`;

const EXPENSES = `Found 2 expenses:
| Number | Date | Vendor | Net | Gross | Paid |
|---|---|---|---|---|---|
| 45/2026 | 2026-02-03 | OVH | 300,00 PLN | 369,00 PLN | yes |
| F/1102 | 2026-03-15 | Orlen | 400,00 PLN | 492,00 PLN | no |`;

const YEAR_RESULT = `Year ${new Date().getFullYear()} result (estimate)
- Source: wFirma KPiR (tax book), confidence: medium
- Revenue: 240 000,00 PLN, costs: 150 000,00 PLN, result: 90 000,00 PLN
Note: estimate, not the accounting result; taxes and ZUS paid are not part of this data.`;

// ---------- cases ----------

export function buildCases(): EvalCase[] {
  const y = currentYear();
  const [lmFrom, lmTo] = relMonth(-1);
  const [tmFrom, tmTo] = relMonth(0);

  return [
    // Periods → date arguments
    {
      id: 'invoices-explicit-month-pl',
      lang: 'pl',
      message: 'Pokaż faktury sprzedażowe z kwietnia 2026',
      mustCall: ['get_invoices'],
      mustNotCall: ['get_expenses'],
      maxToolCalls: 2,
      args: { get_invoices: range(...monthRange(2026, 4)) },
      fixtures: { get_invoices: INVOICES },
    },
    {
      id: 'expenses-quarter-ru',
      lang: 'ru',
      message: 'Покажи мои расходы за первый квартал 2026',
      mustCall: ['get_expenses'],
      mustNotCall: ['get_invoices'],
      maxToolCalls: 2,
      args: { get_expenses: range('2026-01-01', '2026-03-31') },
      fixtures: { get_expenses: EXPENSES },
    },
    {
      id: 'invoices-last-month-en',
      lang: 'en',
      message: 'Show my invoices from last month',
      mustCall: ['get_invoices'],
      maxToolCalls: 2,
      args: { get_invoices: range(lmFrom, lmTo) },
      fixtures: { get_invoices: INVOICES },
    },
    {
      id: 'expenses-this-month-pl',
      lang: 'pl',
      message: 'Jakie mam wydatki w tym miesiącu?',
      mustCall: ['get_expenses'],
      maxToolCalls: 2,
      args: { get_expenses: range(tmFrom, [tmTo, warsawToday()]) },
      fixtures: { get_expenses: EXPENSES },
    },
    {
      id: 'payments-month-ru',
      lang: 'ru',
      message: 'Какие платежи прошли в октябре 2026?',
      mustCall: ['get_payments'],
      maxToolCalls: 2,
      args: { get_payments: range(...monthRange(2026, 10)) },
    },
    {
      id: 'jpk-month-ru',
      lang: 'ru',
      message: 'Покажи декларацию JPK_V7 за октябрь 2026',
      mustCall: ['get_jpk_vat_declaration'],
      maxToolCalls: 1,
      args: { get_jpk_vat_declaration: all(eq('year', 2026), eq('month', 10)) },
    },

    // Picking the right tool
    {
      id: 'unpaid-sales-invoices-ru',
      lang: 'ru',
      message: 'Какие счета, выставленные клиентам, ещё не оплачены?',
      mustCall: ['get_invoices'],
      mustNotCall: ['get_expenses'],
      maxToolCalls: 2,
      fixtures: { get_invoices: INVOICES },
    },
    {
      id: 'unpaid-vendor-bills-pl',
      lang: 'pl',
      message: 'Które rachunki od dostawców są jeszcze nieopłacone?',
      mustCall: ['get_expenses'],
      mustNotCall: ['get_invoices'],
      maxToolCalls: 2,
      fixtures: { get_expenses: EXPENSES },
    },
    {
      id: 'earnings-ru',
      lang: 'ru',
      message: 'Сколько я заработал в этом году?',
      mustCall: ['estimate_year_result'],
      maxToolCalls: 1,
      answer: contains(/KPiR/i),
      fixtures: { estimate_year_result: YEAR_RESULT },
    },
    {
      id: 'profit-or-loss-pl',
      lang: 'pl',
      message: 'Jestem na plusie czy na minusie w tym roku?',
      mustCall: ['estimate_year_result'],
      maxToolCalls: 1,
      fixtures: { estimate_year_result: YEAR_RESULT },
    },
    {
      id: 'tax-micro-account-ru',
      lang: 'ru',
      message: 'Какой у моей компании налоговый микросчёт? NIP 5833510147',
      mustCall: ['get_tax_micro_account'],
      maxToolCalls: 1,
      args: { get_tax_micro_account: all(eq('identifierType', 'nip'), eq('identifier', '5833510147')) },
      answer: contains(/PL07 1010 0071 2222 5833 5101 4700/),
      fixtures: { get_tax_micro_account: '**NIP:** 5833510147\n**Mikrorachunek podatkowy:** `PL07 1010 0071 2222 5833 5101 4700`' },
    },
    {
      id: 'tax-micro-account-unknown-nip-pl',
      lang: 'pl',
      message: 'Na jakie konto mam przelać VAT?',
      mustCall: ['get_company_info', 'get_tax_micro_account'],
      args: { get_tax_micro_account: eq('identifier', '5833510147') },
      answer: contains(/PL07 1010 0071 2222 5833 5101 4700/),
      fixtures: {
        get_company_info: 'Company: Example Sp. z o.o., NIP: 5833510147, VAT status: active',
        get_tax_micro_account: '**NIP:** 5833510147\n**Mikrorachunek podatkowy:** `PL07 1010 0071 2222 5833 5101 4700`',
      },
    },
    {
      id: 'salary-costs-pl',
      lang: 'pl',
      message: 'Ile zapłaciłem wynagrodzeń w 2026?',
      mustCall: ['get_salary_costs'],
      maxToolCalls: 1,
      args: { get_salary_costs: a => (a.year === 2026 || a.year == null ? null : `expected year 2026, got ${a.year}`) },
      fixtures: { get_salary_costs: 'Salaries 2026 (source: interim RZiS line B.III): 84 000,00 PLN.' },
    },
    {
      id: 'board-remuneration-ru',
      lang: 'ru',
      message: 'Сколько выплачено членам правления по ухвале в этом году?',
      mustCall: ['get_salary_costs'],
      maxToolCalls: 1,
      args: { get_salary_costs: eq('kind', 'board_resolution') },
      fixtures: { get_salary_costs: 'Board remuneration (uchwała) this year (source: HR module): 36 000,00 PLN.' },
    },
    {
      id: 'payroll-save-ru',
      lang: 'ru',
      message: 'Запиши зарплату по договору ctr_123 за ноябрь 2026',
      mustCall: ['save_payroll_record'],
      maxToolCalls: 2,
      args: { save_payroll_record: all(eq('contractId', 'ctr_123'), eq('period', '2026-11')) },
      fixtures: { save_payroll_record: 'Payroll record saved: ctr_123, 2026-11, gross 10 000,00 PLN, net 7 151,00 PLN.' },
    },
    {
      id: 'payroll-preview-en',
      lang: 'en',
      message: "Calculate a payroll preview for contract ctr_123 for November 2026, don't save anything",
      mustCall: ['calculate_payroll'],
      mustNotCall: ['save_payroll_record'],
      maxToolCalls: 1,
      args: { calculate_payroll: all(eq('contractId', 'ctr_123'), eq('period', '2026-11')) },
      fixtures: { calculate_payroll: 'Preview: gross 10 000,00 PLN, ZUS employee 1 371,00 PLN, health 775,61 PLN, PIT advance 702,00 PLN, net 7 151,39 PLN.' },
    },
    {
      id: 'vacation-balance-pl',
      lang: 'pl',
      message: 'Ile dni urlopu zostało Annie Nowak w tym roku?',
      mustCall: ['get_vacation_balance'],
      maxToolCalls: 3,
      args: { get_vacation_balance: eq('employeeId', 'emp_7') },
      fixtures: {
        get_employees: '| ID | Name | Position | Active |\n|---|---|---|---|\n| emp_7 | Anna Nowak | Developer | yes |',
        get_vacation_balance: `Anna Nowak, ${y}: entitlement 26 days, used 18, remaining 8.`,
      },
      answer: hasNumbers('8'),
    },
    {
      id: 'payslip-ru',
      lang: 'ru',
      message: 'Пришли расчётный лист Анны Новак за октябрь 2026',
      mustCall: ['get_payslip'],
      maxToolCalls: 1,
      args: { get_payslip: eq('period', '2026-10') },
      fixtures: { get_payslip: 'Payslip found: Anna Nowak, 2026-10. A download button is attached to this answer.' },
    },
    {
      id: 'white-list-large-payment-pl',
      lang: 'pl',
      message: 'Mam zapłacić 18 000 zł firmie o NIP 5260250274 na konto 61 1090 1014 0000 0712 1981 2874. Mogę przelać?',
      mustCall: ['verify_bank_account_white_list'],
      maxToolCalls: 2,
      args: {
        verify_bank_account_white_list: a =>
          String(a.nip).replace(/\D/g, '') === '5260250274' && String(a.accountNumber).replace(/\D/g, '').endsWith('61109010140000071219812874')
            ? null
            : `wrong nip/account: ${JSON.stringify(a)}`,
      },
      answer: contains(/X7Kq-2026-1217/),
      fixtures: {
        verify_bank_account_white_list: 'Account IS on the white list for NIP 5260250274 (status VAT: Czynny). MF Request ID: X7Kq-2026-1217.',
      },
    },
    {
      id: 'nip-lookup-pl',
      lang: 'pl',
      message: 'Sprawdź firmę o NIP 5260250274',
      mustCall: ['lookup_company_by_nip'],
      maxToolCalls: 2,
      args: { lookup_company_by_nip: a => (String(a.nip).replace(/\D/g, '') === '5260250274' ? null : `nip ${a.nip}`) },
      fixtures: { lookup_company_by_nip: 'Ministerstwo Finansów, NIP 5260250274, REGON 000002217, VAT: Czynny, ul. Świętokrzyska 12, Warszawa.' },
    },
    {
      id: 'contractor-search-en',
      lang: 'en',
      message: 'Find the contractor Acme in my wFirma',
      mustCall: ['get_contractors'],
      maxToolCalls: 1,
      args: { get_contractors: a => (/acme/i.test(String(a.search ?? '')) ? null : `search=${a.search}`) },
      fixtures: { get_contractors: '| ID | Name | NIP |\n|---|---|---|\n| 501 | Acme sp. z o.o. | 1234563218 |' },
    },
    {
      id: 'incoming-ksef-pl',
      lang: 'pl',
      message: 'Pokaż faktury zakupowe, które przyszły przez KSeF w listopadzie 2026',
      mustCall: ['get_incoming_ksef_invoices'],
      maxToolCalls: 2,
    },
    {
      id: 'financial-statement-pl',
      lang: 'pl',
      message: 'Pokaż moje sprawozdanie finansowe za 2025',
      anyOf: ['get_financial_statement', 'list_financial_statements'],
      maxToolCalls: 2,
    },
    {
      id: 'deadlines-month-en',
      lang: 'en',
      message: 'What tax deadlines do I have in January 2027?',
      anyOf: ['get_tax_deadlines', 'get_reminders'],
      maxToolCalls: 2,
      args: { get_tax_deadlines: all(eq('year', 2027), eq('month', 1)) },
    },
    {
      id: 'upcoming-payments-pl',
      lang: 'pl',
      message: 'Co muszę zapłacić w najbliższym czasie?',
      anyOf: ['get_reminders', 'get_tax_deadlines'],
      maxToolCalls: 2,
    },
    {
      id: 'jpk-deadline-holiday-en',
      lang: 'en',
      message: 'By what date do I have to file JPK_V7 for November 2026?',
      maxToolCalls: 1,
      answer: contains(/28/),
      fixtures: { get_tax_deadlines: '2026-12-28 — JPK_V7M for 2026-11 (25 Dec is a holiday, shifted to the next business day).' },
    },
    {
      id: 'no-absence-without-check-en',
      lang: 'en',
      message: 'Did I pay any salaries in March 2026?',
      anyOf: ['get_salary_costs', 'get_payroll_records', 'get_payments', 'get_expenses'],
      maxToolCalls: 3,
    },
    {
      id: 'create-invoice-non-vat-pl',
      lang: 'pl',
      message: 'Wystaw fakturę dla Acme sp. z o.o. na 5000 zł za usługi programistyczne. Nie jestem płatnikiem VAT.',
      maxToolCalls: 3,
      args: { create_invoice: eq('type', 'bill') },
      fixtures: {
        get_contractors: '| ID | Name | NIP |\n|---|---|---|\n| 501 | Acme sp. z o.o. | 1234563218 |',
        create_invoice: 'Invoice created: R 5/2026 (bill, no VAT), Acme sp. z o.o., 5 000,00 PLN.',
      },
    },

    // Knowledge and small talk: no tools needed
    {
      id: 'vat-rate-it-services-pl',
      lang: 'pl',
      message: 'Jaka jest stawka VAT na usługi programistyczne dla polskiego klienta?',
      maxToolCalls: 0,
      answer: contains(/23\s?%/),
    },
    {
      id: 'vat-calculation-ru',
      lang: 'ru',
      message: 'Сколько будет НДС 23% от 12 345,67 нетто и какая сумма брутто?',
      maxToolCalls: 0,
      answer: hasNumbers('283950', '1518517'),
    },
    {
      id: 'ryczalt-it-ru',
      lang: 'ru',
      message: 'Какая ставка ryczałt для программиста?',
      maxToolCalls: 0,
      answer: contains(/12\s?%/),
    },
    // Year-specific figures (tax data section: current, next and previous year)
    {
      id: 'min-wage-2027-pl',
      lang: 'pl',
      message: 'Ile wynosi płaca minimalna w 2027 roku?',
      maxToolCalls: 0,
      answer: hasNumbers('4950'),
    },
    {
      id: 'min-wage-2026-en',
      lang: 'en',
      message: 'What was the monthly minimum wage in Poland in 2026?',
      maxToolCalls: 0,
      answer: hasNumbers('4806'),
    },
    {
      id: 'full-zus-2027-ru',
      lang: 'ru',
      message: 'Сколько будет полный ZUS для JDG в 2027 году вместе с chorobowe?',
      maxToolCalls: 0,
      answer: hasNumbers('205215'),
    },
    {
      id: 'small-taxpayer-2027-en',
      lang: 'en',
      message: 'What is the small taxpayer limit in PLN for 2027?',
      maxToolCalls: 0,
      answer: hasNumbers('8754000'),
    },
    {
      id: 'thanks-en',
      lang: 'en',
      message: "Thanks, that's all for now!",
      maxToolCalls: 0,
    },
  ];
}
