import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { LangGraphAgentRunner } from '../langgraph-agent-runner';
import { hrService } from '../../hr/hr.instance';

jest.mock('../tools', () => ({ createAllTools: jest.fn(() => []) }));
jest.mock('../../hr/hr.instance', () => ({ hrService: { findPayslips: jest.fn() } }));
jest.mock('../../../utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const findPayslips = hrService.findPayslips as jest.Mock;

function setup(responses: AIMessage[]) {
  const bound: { tools: string[] } = { tools: [] };
  const fakeModel = {
    bindTools: (tools: { name: string }[]) => {
      bound.tools = tools.map(t => t.name);
      return { invoke: async (_m: BaseMessage[]) => responses.shift() ?? new AIMessage('done') };
    },
  };
  jest.spyOn(LangGraphAgentRunner, 'createModel').mockReturnValue(fakeModel as never);
  const credentials = { getLLMCredentials: jest.fn().mockResolvedValue({ provider: 'openai', apiKey: 'sk', model: 'gpt-4o' }) };
  const wfirma = { getServiceForUser: jest.fn().mockResolvedValue({}) };
  const runner = new LangGraphAgentRunner(credentials as never, wfirma as never, {} as never, {} as never, undefined, null);
  return { runner, bound };
}

const callPayslip = () => new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'get_payslip', args: {} }] });

afterEach(() => jest.restoreAllMocks());
beforeEach(() => findPayslips.mockReset());

describe('LangGraphAgentRunner payslip attachments', () => {
  test('binds get_payslip and returns the attachments its calls collected', async () => {
    findPayslips.mockResolvedValue({ status: 'ok', employeeName: null, period: '2026-11', attachments: [{ kind: 'record', recordId: 'r1', period: '2026-11' }] });
    const { runner, bound } = setup([callPayslip(), callPayslip()]);
    const result = await runner.run([], 'send my payslip', 'u1', 'conv', 'openai', { aiBudget: null });
    expect(bound.tools).toContain('get_payslip');
    expect(result.payslips).toEqual([{ kind: 'record', recordId: 'r1', period: '2026-11' }]);
  });

  test('no payslip tool call → no attachments', async () => {
    const { runner } = setup([new AIMessage('hello')]);
    const result = await runner.run([], 'hi', 'u1', 'conv', 'openai', { aiBudget: null });
    expect(result.payslips).toEqual([]);
  });

  test('a non-private audience: the tool refuses without a lookup', async () => {
    const { runner } = setup([callPayslip()]);
    const result = await runner.run([], 'send my payslip', 'u1', 'conv', 'openai', { aiBudget: null, audiencePrivate: false });
    expect(findPayslips).not.toHaveBeenCalled();
    expect(result.payslips).toEqual([]);
  });
});
