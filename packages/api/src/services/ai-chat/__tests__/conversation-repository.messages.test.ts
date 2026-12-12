import { ConversationRepository } from '../conversation-repository';

function build(rows: unknown[] = []) {
  const tx = { $queryRaw: jest.fn().mockResolvedValue(rows), aIConversation: { update: jest.fn() } };
  const prisma = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
  };
  return { repo: new ConversationRepository(prisma as any), prisma, tx };
}

describe('ConversationRepository.appendMessages', () => {
  test('appends atomically with one jsonb concatenation statement', async () => {
    const { repo, prisma } = build();
    const msg = { id: 'a', role: 'user', content: 'x', timestamp: new Date('2026-01-01T00:00:00Z') } as any;
    await repo.appendMessages('conv', [msg]);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = prisma.$executeRaw.mock.calls[0];
    const sql = strings.join('?');
    expect(sql).toContain('ai_conversations');
    expect(sql).toContain("|| ?::jsonb");
    expect(values).toContain(JSON.stringify([msg]));
    expect(values).toContain('conv');
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(values.some((v: unknown) => v instanceof Date)).toBe(true);
  });

  test('throws when no row was updated (deleted or missing conversation)', async () => {
    const { repo, prisma } = build();
    prisma.$executeRaw.mockResolvedValue(0);
    await expect(repo.appendMessages('conv', [])).rejects.toThrow('Conversation not found');
  });
});

describe('ConversationRepository.updateMessageMetadata', () => {
  test('locks the row, merges the patch and writes inside a transaction', async () => {
    const { repo, prisma, tx } = build([
      { messages: [{ id: 'm1', metadata: { model: 'x', receipt: { ocrId: 'o', ownerId: 'u', status: 'pending' } } }, { id: 'm2' }] },
    ]);
    await repo.updateMessageMetadata('conv', 'm1', { receipt: { ocrId: 'o', ownerId: 'u', status: 'added' } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.calls[0][0].join('?')).toContain('FOR UPDATE');
    const data = tx.aIConversation.update.mock.calls[0][0].data.messages;
    expect(data[0].metadata).toEqual({ model: 'x', receipt: { ocrId: 'o', ownerId: 'u', status: 'added' } });
    expect(data[1]).toEqual({ id: 'm2' });
  });

  test('throws when the message is missing and writes nothing', async () => {
    const { repo, tx } = build([{ messages: [{ id: 'm2' }] }]);
    await expect(repo.updateMessageMetadata('conv', 'm1', {})).rejects.toThrow('Message not found');
    expect(tx.aIConversation.update).not.toHaveBeenCalled();
  });
});

describe('ConversationRepository.transitionReceiptStatus', () => {
  const msgs = (status: string) => [{ id: 'm1', metadata: { receipt: { ocrId: 'o', ownerId: 'u', status } } }];

  test('moves pending -> added under FOR UPDATE', async () => {
    const { repo, tx } = build([{ messages: msgs('pending') }]);
    expect(await repo.transitionReceiptStatus('conv', 'm1', 'pending', 'added')).toBe(true);
    expect(tx.$queryRaw.mock.calls[0][0].join('?')).toContain('FOR UPDATE');
    expect(tx.$queryRaw.mock.calls[0][0].join('?')).toContain('"deletedAt" IS NULL');
    expect(tx.aIConversation.update.mock.calls[0][0].data.messages[0].metadata.receipt.status).toBe('added');
  });

  test('returns false and writes nothing when the card is not in the expected state', async () => {
    const { repo, tx } = build([{ messages: msgs('added') }]);
    expect(await repo.transitionReceiptStatus('conv', 'm1', 'pending', 'expired')).toBe(false);
    expect(tx.aIConversation.update).not.toHaveBeenCalled();
  });

  test('from === to is a locked check without a write', async () => {
    const { repo, tx } = build([{ messages: msgs('pending') }]);
    expect(await repo.transitionReceiptStatus('conv', 'm1', 'pending', 'pending')).toBe(true);
    expect(tx.aIConversation.update).not.toHaveBeenCalled();
  });
});
