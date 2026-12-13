import { DocumentHandler } from '../document-handler';
import { HrAdminOnlyError } from '../../hr/hr-access';
import { HrFileError } from '../../hr/wfirma-import/types';
import { StatementParseError } from '../../financial-statements/statement.types';
import { emptySummary } from '../../hr/wfirma-import/planner';

const link = { id: 'l1', userId: 'u1', activeConversationId: null };
const result = { importId: 'imp-1', kind: 'payroll' as const, status: 'applied' as const, summary: { ...emptySummary(), created: 24 }, pending: [] };

function ctx(document: Record<string, unknown>, chatType = 'private') {
  return {
    from: { id: 42, language_code: 'en' },
    chat: { type: chatType },
    message: { document },
    telegram: { getFileLink: jest.fn().mockResolvedValue(new URL('https://files.example/doc')) },
    reply: jest.fn().mockResolvedValue({ chat: { id: 1 }, message_id: 2 }),
    sendChatAction: jest.fn(),
  };
}
const replies = (c: ReturnType<typeof ctx>) => c.reply.mock.calls.map((x) => String(x[0])).join('\n');

function handler(over: Partial<ConstructorParameters<typeof DocumentHandler>[0]> = {}) {
  const deps = {
    importHrFile: jest.fn().mockResolvedValue(result),
    uploadStatement: jest.fn().mockResolvedValue({ periodFrom: '2026-01-01', periodTo: '2026-11-30' }),
    download: jest.fn().mockResolvedValue(Buffer.from('x')),
    ...over,
  };
  return { h: new DocumentHandler(deps), deps };
}

describe('DocumentHandler', () => {
  it('imports a payroll xlsx and replies with the counts', async () => {
    const { h, deps } = handler();
    const c = ctx({ file_id: 'f', file_name: 'Tabela_13122026.xlsx', file_size: 7800 });
    await h.handleDocument(c, link);
    expect(deps.importHrFile).toHaveBeenCalledWith('u1', expect.any(Buffer), 'Tabela_13122026.xlsx');
    expect(replies(c)).toContain('24');
  });

  it('falls back to the statement upload for an xlsx that is not an HR file', async () => {
    const { h, deps } = handler({ importHrFile: jest.fn().mockRejectedValue(new HrFileError('not_hr_file')) });
    const c = ctx({ file_id: 'f', file_name: 'rzis.xlsx', file_size: 7800 });
    await h.handleDocument(c, link);
    expect(deps.uploadStatement).toHaveBeenCalledWith('u1', expect.any(Buffer), 'rzis.xlsx');
    expect(replies(c)).toContain('30.11.2026');
  });

  it('sends an xml straight to the statement upload', async () => {
    const { h, deps } = handler();
    await h.handleDocument(ctx({ file_id: 'f', file_name: 'sprawozdanie.xml', file_size: 100 }), link);
    expect(deps.importHrFile).not.toHaveBeenCalled();
    expect(deps.uploadStatement).toHaveBeenCalled();
  });

  it('a file over 5 MB gets the size message and is not downloaded', async () => {
    const { h, deps } = handler();
    const c = ctx({ file_id: 'f', file_name: 'a.xlsx', file_size: 6 * 1024 * 1024 });
    await h.handleDocument(c, link);
    expect(deps.download).not.toHaveBeenCalled();
    expect(replies(c)).toContain('5 MB');
  });

  it('a member gets the admin-only text and nothing is imported', async () => {
    const { h, deps } = handler({ importHrFile: jest.fn().mockRejectedValue(new HrAdminOnlyError()) });
    const c = ctx({ file_id: 'f', file_name: 'Tabela.xlsx', file_size: 100 });
    await h.handleDocument(c, link);
    expect(replies(c).toLowerCase()).toContain('admin');
    expect(deps.uploadStatement).not.toHaveBeenCalled();
  });

  it('an unrecognized xlsx (neither HR nor statement) gets "could not recognize"', async () => {
    const { h } = handler({
      importHrFile: jest.fn().mockRejectedValue(new HrFileError('not_hr_file')),
      uploadStatement: jest.fn().mockRejectedValue(new StatementParseError('unsupported_format')),
    });
    const c = ctx({ file_id: 'f', file_name: 'random.xlsx', file_size: 100 });
    await h.handleDocument(c, link);
    expect(replies(c)).toContain('could not recognize');
  });

  it('a pdf gets "could not recognize" without download', async () => {
    const { h, deps } = handler();
    const c = ctx({ file_id: 'f', file_name: 'a.pdf', file_size: 100 });
    await h.handleDocument(c, link);
    expect(deps.download).not.toHaveBeenCalled();
    expect(replies(c)).toContain('could not recognize');
  });

  it('ignores documents in group chats', async () => {
    const { h, deps } = handler();
    const c = ctx({ file_id: 'f', file_name: 'Tabela.xlsx', file_size: 100 }, 'group');
    await h.handleDocument(c, link);
    expect(deps.download).not.toHaveBeenCalled();
    expect(c.reply).not.toHaveBeenCalled();
  });

  it('held rows end with a hint to confirm', async () => {
    const held = { ...result, status: 'needs_confirmation' as const, summary: { ...emptySummary(), held: 1 }, pending: [{ index: 0, kind: 'payroll' as const, name: 'Kowalski Jan', reason: 'unknown_person' as const, data: {} as never }] };
    const { h } = handler({ importHrFile: jest.fn().mockResolvedValue(held) });
    const c = ctx({ file_id: 'f', file_name: 'Tabela.xlsx', file_size: 100 });
    await h.handleDocument(c, link);
    expect(replies(c)).toContain('Kowalski Jan');
    expect(replies(c)).toContain('HR section');
  });
});
