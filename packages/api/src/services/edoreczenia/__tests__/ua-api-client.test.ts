import axios from 'axios';
import { UAApiClient } from '../ua-api-client';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const ADE = 'AE:PL-12345-67890-ABCDE-12';

/** A list item as UA API v3 returns it with format=metadata (uaapi_3.0.8.2.yaml, Message). */
function listed(id: string, overrides: { from?: Record<string, unknown>; messageType?: string; meta?: Record<string, unknown>; control?: Record<string, unknown> } = {}) {
  return {
    messageControlData: { opened: false, status: 'Czeka na doręczenie', messageType: overrides.messageType ?? 'Message', daysToReceive: 9, ...overrides.control },
    messageMetadata: {
      messageId: id,
      subject: 'Wezwanie do złożenia wyjaśnień',
      from: overrides.from ?? { eDeliveryAddress: 'AE:PL-11111-22222-USKAR-11', contributor: { companyName: 'Urząd Skarbowy Gdańsk' } },
      to: [{ eDeliveryAddress: ADE }],
      timestamp: '2026-10-01T08:00:05Z',
      submissionDate: '2026-10-01T08:00:01Z',
      eventDate: '2026-10-01T08:00:03Z',
      shippingService: 'electronic',
      ...overrides.meta,
    },
  };
}

describe('UAApiClient', () => {
  const get = jest.fn();
  let client: UAApiClient;
  beforeEach(() => {
    mockedAxios.create.mockReturnValue({ get } as never);
    get.mockReset();
    // Construct after the axios.create mock is set so this.http === { get }.
    client = new UAApiClient({ baseUrl: 'https://int.example', adeAddress: ADE, tokenProvider: { getToken: async () => 'TOK' } });
  });

  describe('listMessages', () => {
    it('lists the mailbox with format=metadata and the Bearer token, keeping the ADE colon unescaped', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { messages: [], total: 0 } });
      await client.listMessages();
      expect(get).toHaveBeenCalledWith(`/${ADE}/messages`, {
        headers: { Authorization: 'Bearer TOK' },
        params: { format: 'metadata', offset: 0, limit: 100 },
      });
    });

    it('never asks for format=full or fullExtended, which would open (read) the letters', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { messages: [listed('M1')], total: 1 } });
      await client.listMessages();
      for (const call of get.mock.calls) expect(call[1].params.format).toBe('metadata');
    });

    it('maps envelope metadata into UAMessageSummary', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { messages: [listed('M1')], total: 1 } });
      const [m] = await client.listMessages();
      expect(m).toEqual({
        messageId: 'M1',
        senderName: 'Urząd Skarbowy Gdańsk',
        subject: 'Wezwanie do złożenia wyjaśnień',
        receivedAt: new Date('2026-10-01T08:00:03Z'), // eventDate: when it reached the box
        opened: false,
        daysToReceive: 9,
      });
    });

    it('falls back to the person name, then the sender ADE, for senderName', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { total: 2, messages: [
        listed('M1', { from: { eDeliveryAddress: 'AE:PL-1', contributor: { firstName: 'Jan', lastName: 'Kowalski' } } }),
        listed('M2', { from: { eDeliveryAddress: 'AE:PL-2' } }),
      ] } });
      const out = await client.listMessages();
      expect(out.map((m) => m.senderName)).toEqual(['Jan Kowalski', 'AE:PL-2']);
    });

    it('falls back to submissionDate, then timestamp, for receivedAt', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { total: 2, messages: [
        listed('M1', { meta: { eventDate: undefined } }),
        listed('M2', { meta: { eventDate: undefined, submissionDate: undefined } }),
      ] } });
      const out = await client.listMessages();
      expect(out[0].receivedAt.toISOString()).toBe('2026-10-01T08:00:01.000Z');
      expect(out[1].receivedAt.toISOString()).toBe('2026-10-01T08:00:05.000Z');
    });

    it('keeps only incoming letters: drops evidences, stubs and messages sent from this ADE', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { total: 4, messages: [
        listed('IN'),
        listed('EVIDENCE', { messageType: 'Evidence' }),
        listed('STUB', { messageType: 'Stub' }),
        listed('SENT', { from: { eDeliveryAddress: ADE } }),
      ] } });
      const out = await client.listMessages();
      expect(out.map((m) => m.messageId)).toEqual(['IN']);
    });

    it('pages through the mailbox until total is reached', async () => {
      const page1 = Array.from({ length: 100 }, (_, i) => listed(`A${i}`));
      get
        .mockResolvedValueOnce({ status: 200, data: { messages: page1, total: 101 } })
        .mockResolvedValueOnce({ status: 200, data: { messages: [listed('B0')], total: 101 } });
      const out = await client.listMessages();
      expect(out).toHaveLength(101);
      expect(get.mock.calls[1][1].params).toEqual({ format: 'metadata', offset: 100, limit: 100 });
    });

    it('stops on an empty page even if total says otherwise', async () => {
      get.mockResolvedValueOnce({ status: 200, data: { messages: [], total: 5 } });
      expect(await client.listMessages()).toEqual([]);
      expect(get).toHaveBeenCalledTimes(1);
    });
  });

  describe('receiveMessage', () => {
    it('reads one letter with format=full and maps text body + attachment metadata', async () => {
      get.mockResolvedValueOnce({ status: 200, data: [{
        messageMetadata: { messageId: 'M1', shippingService: 'electronic' },
        textBody: 'Treść pisma',
        attachments: [{ order: 1, attachmentId: 'A1', file: { fileMetadata: { fileId: 'F1', filename: 'wezwanie.pdf', contentType: 'application/pdf', size: 2048 } } }],
      }] });
      const out = await client.receiveMessage('M1');
      expect(get).toHaveBeenCalledWith(`/${ADE}/messages/M1`, {
        headers: { Authorization: 'Bearer TOK' },
        params: { format: 'full' },
      });
      expect(out).toEqual({
        messageId: 'M1',
        bodyText: 'Treść pisma',
        attachments: [{ filename: 'wezwanie.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }],
      });
    });

    it('returns null while the box is still preparing the letter (202 MessagePending)', async () => {
      get.mockResolvedValueOnce({ status: 202, data: { status: 'IN_PROGRESS' } });
      expect(await client.receiveMessage('M1')).toBeNull();
    });

    it('defaults missing attachment fields and an empty body', async () => {
      get.mockResolvedValueOnce({ status: 200, data: [{ messageMetadata: { messageId: 'M1' }, attachments: [{ attachmentId: 'A1' }] }] });
      const out = await client.receiveMessage('M1');
      expect(out).toEqual({ messageId: 'M1', bodyText: '', attachments: [{ filename: 'attachment', mimeType: 'application/octet-stream', sizeBytes: 0 }] });
    });

    it('escapes characters in the message id', async () => {
      get.mockResolvedValueOnce({ status: 200, data: [{ messageMetadata: { messageId: 'a/b' } }] });
      await client.receiveMessage('a/b');
      expect(get.mock.calls[0][0]).toBe(`/${ADE}/messages/a%2Fb`);
    });
  });
});
