import express from 'express';
import request from 'supertest';

const mockSvc = {
  recognize: jest.fn(),
  claim: jest.fn(),
  release: jest.fn(),
  createExpense: jest.fn(),
  cancel: jest.fn(),
};
const mockRepo = {
  findAuthorized: jest.fn(),
  appendMessages: jest.fn(),
  updateMessageMetadata: jest.fn(),
  transitionReceiptStatus: jest.fn(),
  getUserDisplayName: jest.fn(),
};
const mockUserFind = jest.fn();

jest.mock('../../services/ocr/receipt-expense.instance', () => ({ receiptExpenseService: mockSvc }));
jest.mock('../../services/ai-chat/conversation-repository', () => ({
  ConversationRepository: jest.fn().mockImplementation(() => mockRepo),
}));
jest.mock('../../lib/prisma', () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFind(...a) } },
}));
jest.mock('../../middleware/rate-limiter.middleware', () => ({
  rateLimiter: () => (_q: unknown, _s: unknown, n: () => void) => n(),
}));
jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'u1', email: 'x@y.z', role: 'user' };
    next();
  },
}));
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import ocrRoutes from '../ocr.routes';

const app = express();
app.use(express.json());
app.use('/api/ocr', ocrRoutes);

const CONV = '11111111-1111-4111-8111-111111111111';
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const parsed = { sellerName: 'Shop' };

const card = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  role: 'assistant',
  content: 'card',
  metadata: { receipt: { ocrId: 'abc', ownerId: 'u1', status: 'pending', ...over } },
});

beforeEach(() => {
  Object.values(mockSvc).forEach((m) => m.mockReset());
  Object.values(mockRepo).forEach((m) => m.mockReset());
  mockUserFind.mockReset();
  mockUserFind.mockResolvedValue({ locale: 'en' });
  mockRepo.findAuthorized.mockResolvedValue({ id: CONV, messages: [card()] });
  mockRepo.getUserDisplayName.mockResolvedValue('Jan Kowalski');
  mockRepo.appendMessages.mockResolvedValue(undefined);
  mockRepo.updateMessageMetadata.mockResolvedValue(undefined);
  mockRepo.transitionReceiptStatus.mockResolvedValue(true);
  mockSvc.release.mockResolvedValue(undefined);
  mockSvc.cancel.mockResolvedValue(undefined);
});

describe('POST /receipt', () => {
  const post = (buf: Buffer = png, type = 'image/png') =>
    request(app).post('/api/ocr/receipt').field('conversationId', CONV).attach('image', buf, { filename: 'r', contentType: type });

  test('rejects application/pdf with 400', async () => {
    const res = await post(Buffer.from('%PDF-1.4'), 'application/pdf');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_file');
    expect(res.body.message).toContain('image');
    expect(mockSvc.recognize).not.toHaveBeenCalled();
  });

  test('rejects >8MB with 413', async () => {
    const res = await post(Buffer.alloc(8 * 1024 * 1024 + 1), 'image/png');
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('file_too_large');
    expect(mockSvc.recognize).not.toHaveBeenCalled();
  });

  test('400 when no file is attached', async () => {
    const res = await request(app).post('/api/ocr/receipt').field('conversationId', CONV);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_file');
  });

  test('404 when conversation not authorized', async () => {
    mockRepo.findAuthorized.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(404);
    expect(mockRepo.findAuthorized).toHaveBeenCalledWith(CONV, 'u1');
    expect(mockSvc.recognize).not.toHaveBeenCalled();
  });

  test('400 on invalid conversationId', async () => {
    const res = await request(app)
      .post('/api/ocr/receipt')
      .field('conversationId', 'nope')
      .attach('image', png, { filename: 'r', contentType: 'image/png' });
    expect(res.status).toBe(400);
  });

  test('appends user + assistant messages with receipt metadata', async () => {
    mockSvc.recognize.mockResolvedValue({ ok: true, ocrId: 'abc', parsed, markdown: 'MD' });
    const res = await post();
    expect(res.status).toBe(200);
    expect(mockSvc.recognize).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', cacheKeyPrefix: 'web:ocr:u1', mimeType: 'image/png', locale: 'en' })
    );
    expect(mockRepo.appendMessages).toHaveBeenCalledTimes(1);
    const [convId, msgs] = mockRepo.appendMessages.mock.calls[0];
    expect(convId).toBe(CONV);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ role: 'user', content: expect.stringContaining('Receipt photo'), authorId: 'u1', authorName: 'Jan Kowalski',
      metadata: { receiptUpload: true },
    });
    expect(msgs[1]).toMatchObject({
      role: 'assistant',
      content: 'MD',
      metadata: { receipt: { ocrId: 'abc', ownerId: 'u1', status: 'pending' } },
    });
    expect(msgs[0].id).not.toBe(msgs[1].id);
    expect(res.body).toEqual({ success: true, data: { ocrId: 'abc', messageId: msgs[1].id, markdown: 'MD' } });
  });

  test.each([
    ['no_openai_key', 'OpenAI'],
    ['recognize_failed', 'Could not read'],
  ])('422 %s with localized message', async (reason, frag) => {
    mockSvc.recognize.mockResolvedValue({ ok: false, reason });
    const res = await post();
    expect(res.status).toBe(422);
    expect(res.body.error).toBe(reason);
    expect(res.body.message).toContain(frag);
    expect(mockRepo.appendMessages).not.toHaveBeenCalled();
  });
});

describe('POST /receipt/:ocrId/expense', () => {
  const body = { conversationId: CONV, messageId: 'm1' };
  const expense = (ocrId = 'abc') => request(app).post(`/api/ocr/receipt/${ocrId}/expense`).send(body);

  test('creates the expense, marks card added and appends the result', async () => {
    mockSvc.claim.mockResolvedValue(parsed);
    mockSvc.createExpense.mockResolvedValue({ markdown: 'DONE' });
    const res = await expense();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { markdown: 'DONE' } });
    expect(mockSvc.claim).toHaveBeenCalledWith('web:ocr:u1:abc');
    expect(mockRepo.transitionReceiptStatus).toHaveBeenCalledWith(CONV, 'm1', 'pending', 'added');
    expect(mockRepo.appendMessages.mock.calls[0][1][0]).toMatchObject({ role: 'assistant', content: 'DONE' });
    expect(mockSvc.release).not.toHaveBeenCalled();
  });

  test('second concurrent /expense call gets 404 and only one expense is created', async () => {
    mockSvc.claim.mockResolvedValueOnce(parsed).mockResolvedValue(null);
    mockSvc.createExpense.mockResolvedValue({ markdown: 'DONE' });
    const [a, b] = await Promise.all([expense(), expense()]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect(mockSvc.createExpense).toHaveBeenCalledTimes(1);
    const loser = a.status === 404 ? a : b;
    expect(loser.body.error).toBe('expired');
    expect(mockRepo.transitionReceiptStatus).toHaveBeenCalledWith(CONV, 'm1', 'pending', 'expired');
  });

  test("another user's ocrId returns 404 (key is namespaced by caller's userId)", async () => {
    const store = new Map([['web:ocr:u2:abc', parsed]]);
    mockSvc.claim.mockImplementation(async (k: string) => store.get(k) ?? null);
    const res = await expense();
    expect(res.status).toBe(404);
    expect(mockSvc.claim).toHaveBeenCalledWith('web:ocr:u1:abc');
    expect(mockSvc.createExpense).not.toHaveBeenCalled();
  });

  test.each([
    ['conversation not authorized', () => mockRepo.findAuthorized.mockResolvedValue(null)],
    ['card owned by someone else', () => mockRepo.findAuthorized.mockResolvedValue({ messages: [card({ ownerId: 'u2' })] })],
    ['card ocrId differs', () => mockRepo.findAuthorized.mockResolvedValue({ messages: [card({ ocrId: 'zzz' })] })],
    ['message has no receipt', () => mockRepo.findAuthorized.mockResolvedValue({ messages: [{ id: 'm1', role: 'assistant' }] })],
  ])('404 without touching Redis when %s', async (_n, setup) => {
    setup();
    const res = await expense();
    expect(res.status).toBe(404);
    expect(mockSvc.claim).not.toHaveBeenCalled();
  });

  test('wFirma failure releases the receipt and returns 502', async () => {
    mockSvc.claim.mockResolvedValue(parsed);
    mockSvc.createExpense.mockRejectedValue(new Error('wFirma down'));
    const res = await expense();
    expect(res.status).toBe(502);
    expect(res.body.message).toContain('wFirma down');
    expect(mockSvc.release).toHaveBeenCalledWith('web:ocr:u1:abc', parsed);
    expect(mockRepo.appendMessages).not.toHaveBeenCalled();
    expect(mockRepo.transitionReceiptStatus).not.toHaveBeenCalledWith(CONV, 'm1', 'pending', 'added');
  });

  test('wFirma failure does not release when the card was cancelled meanwhile', async () => {
    mockSvc.claim.mockResolvedValue(parsed);
    mockSvc.createExpense.mockRejectedValue(new Error('boom'));
    mockRepo.transitionReceiptStatus.mockResolvedValue(false);
    const res = await expense();
    expect(res.status).toBe(502);
    expect(mockSvc.release).not.toHaveBeenCalled();
  });

  test('expense created while card was cancelled meanwhile: still appends the expense message', async () => {
    mockSvc.claim.mockResolvedValue(parsed);
    mockSvc.createExpense.mockResolvedValue({ markdown: 'DONE' });
    mockRepo.transitionReceiptStatus.mockResolvedValue(false);
    const res = await expense();
    expect(res.status).toBe(200);
    expect(mockRepo.appendMessages.mock.calls[0][1][0]).toMatchObject({ content: 'DONE' });
    expect(mockSvc.release).not.toHaveBeenCalled();
  });

  test.each(['added', 'expired', 'cancelled'])('expense on a %s card is rejected with 409 and changes nothing', async (status) => {
    mockRepo.findAuthorized.mockResolvedValue({ messages: [card({ status })] });
    const res = await expense();
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ success: false, error: 'not_pending', status });
    expect(mockSvc.claim).not.toHaveBeenCalled();
    expect(mockRepo.transitionReceiptStatus).not.toHaveBeenCalled();
  });

  test('still returns 502 when release itself throws', async () => {
    mockSvc.claim.mockResolvedValue(parsed);
    mockSvc.createExpense.mockRejectedValue(new Error('boom'));
    mockSvc.release.mockRejectedValue(new Error('redis down'));
    const res = await expense();
    expect(res.status).toBe(502);
  });

  test('does not fail after a successful create if bookkeeping fails', async () => {
    mockSvc.claim.mockResolvedValue(parsed);
    mockSvc.createExpense.mockResolvedValue({ markdown: 'DONE' });
    mockRepo.updateMessageMetadata.mockRejectedValue(new Error('db'));
    const res = await expense();
    expect(res.status).toBe(200);
    expect(mockSvc.release).not.toHaveBeenCalled();
  });
});

describe('POST /receipt/:ocrId/cancel', () => {
  const body = { conversationId: CONV, messageId: 'm1' };

  test('204, drops the cache key and marks the card cancelled', async () => {
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send(body);
    expect(res.status).toBe(204);
    expect(mockSvc.cancel).toHaveBeenCalledWith('web:ocr:u1:abc');
    expect(mockRepo.transitionReceiptStatus).toHaveBeenCalledWith(CONV, 'm1', 'pending', 'cancelled');
  });

  test('appends a localized "cancelled" assistant message to the history', async () => {
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send({ ...body, locale: 'ru' });
    expect(res.status).toBe(204);
    expect(mockRepo.appendMessages).toHaveBeenCalledTimes(1);
    const [convId, msgs] = mockRepo.appendMessages.mock.calls[0];
    expect(convId).toBe(CONV);
    expect(msgs).toEqual([expect.objectContaining({ role: 'assistant', content: expect.stringContaining('Отменено') })]);
  });

  test('no history message when the card was no longer pending (lost the race)', async () => {
    mockRepo.transitionReceiptStatus.mockResolvedValue(false);
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send(body);
    expect(res.status).toBe(204);
    expect(mockRepo.appendMessages).not.toHaveBeenCalled();
  });

  test('a failing history append does not fail the cancel', async () => {
    mockRepo.appendMessages.mockRejectedValue(new Error('db'));
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send(body);
    expect(res.status).toBe(204);
  });

  test('cancel on an added card is rejected (409)', async () => {
    mockRepo.findAuthorized.mockResolvedValue({ messages: [card({ status: 'added' })] });
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send(body);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ success: false, error: 'not_pending', status: 'added' });
    expect(mockSvc.cancel).not.toHaveBeenCalled();
    expect(mockRepo.transitionReceiptStatus).not.toHaveBeenCalled();
  });

  test('404 for a card the caller does not own', async () => {
    mockRepo.findAuthorized.mockResolvedValue({ messages: [card({ ownerId: 'u2' })] });
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send(body);
    expect(res.status).toBe(404);
    expect(mockSvc.cancel).not.toHaveBeenCalled();
  });

  test('400 on invalid body', async () => {
    const res = await request(app).post('/api/ocr/receipt/abc/cancel').send({});
    expect(res.status).toBe(400);
  });
});
