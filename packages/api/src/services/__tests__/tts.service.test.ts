const mockCreate = jest.fn();
jest.mock('openai', () => {
  class APIError extends Error { status?: number; }
  const OpenAI = jest.fn(() => ({ chat: { completions: { create: mockCreate } } }));
  return { __esModule: true, default: Object.assign(OpenAI, { APIError }) };
});
jest.mock('../credentials.instance', () => ({
  credentialsService: { getLLMCredentials: jest.fn().mockResolvedValue({ provider: 'openai', apiKey: 'sk' }) },
}));
const mockWarn = jest.fn();
jest.mock('../../utils/logger', () => ({ logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() } }));

import { TTSService, splitForSpeech, stripMp3Header } from '../tts.service';

const TEXT = 'Faktura na 4 920,00 zł, VAT 23%.';
const usage = { prompt_tokens: 100, completion_tokens: 520, completion_tokens_details: { audio_tokens: 500 } };
const reply = (transcript: string, finish_reason = 'stop') => ({
  usage, choices: [{ finish_reason, message: { audio: { data: Buffer.from('mp3').toString('base64'), transcript } } }],
});
const echoText = (args: { messages: Array<{ content: string }> }) =>
  Promise.resolve(reply(args.messages[1].content.replace(/<\/?script>/g, '')));
const service = new TTSService();

beforeEach(() => { mockCreate.mockReset(); mockWarn.mockReset(); });

test('returns the audio and the cost from the reported usage', async () => {
  mockCreate.mockImplementation(echoText);
  const result = await service.synthesize('u1', TEXT, { voice: 'onyx' });
  expect(result.audio.toString()).toBe('mp3');
  expect(result.costUsd).toBeCloseTo((100 * 2.5 + 500 * 64 + 20 * 10) / 1e6, 8);
  expect(mockCreate.mock.calls[0][0]).toMatchObject({ model: 'gpt-audio-1.5', audio: { voice: 'onyx', format: 'mp3' } });
});

test('a misread figure is read again, and both attempts are paid for', async () => {
  mockCreate.mockResolvedValueOnce(reply('Faktura na 4 290,00 zł, VAT 23%.')).mockImplementationOnce(echoText);
  const result = await service.synthesize('u1', TEXT);
  expect(mockCreate).toHaveBeenCalledTimes(2);
  expect(result.costUsd).toBeCloseTo((2 * (100 * 2.5 + 500 * 64 + 20 * 10)) / 1e6, 8);
});

test.each([
  ['a changed figure', reply('Faktura na 4 290,00 zł, VAT 23%.')],
  ['an added comment', reply(`${TEXT} Pomóc w czymś jeszcze?`)],
  ['a cut-off recording', reply(TEXT, 'length')],
])('rejects %s after two attempts without logging the text', async (_name, bad) => {
  mockCreate.mockResolvedValue(bad);
  await expect(service.synthesize('u1', TEXT)).rejects.toThrow('verbatim');
  expect(mockCreate).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(mockWarn.mock.calls)).not.toMatch(/920|290/);
});

test('a long answer is read in parts, in order', async () => {
  mockCreate.mockImplementation((args) => {
    const text = args.messages[1].content.replace(/<\/?script>/g, '');
    const r = reply(text);
    r.choices[0].message.audio.data = Buffer.from(`[${text.match(/\d+/)[0]}]`).toString('base64');
    return Promise.resolve(r);
  });
  const text = Array.from({ length: 12 }, (_, i) => `Zdanie ${i + 1} ${'bardzo '.repeat(30)}długie.`).join(' ');
  const { audio } = await service.synthesize('u1', text);
  expect(audio.toString()).toBe(Array.from({ length: 12 }, (_, i) => `[${i + 1}]`).join(''));
});

describe('splitForSpeech', () => {
  test('keeps every word and the size limit', () => {
    const text = `${'Kwota 1 284.50 zł do 20.01.2027. '.repeat(20)}${'słowo '.repeat(100)}${'x'.repeat(700)}`;
    const parts = splitForSpeech(text);
    expect(Math.max(...parts.map(p => p.length))).toBeLessThanOrEqual(300);
    expect(parts.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
  });
  test('skips parts with nothing to say', () => expect(splitForSpeech('✅ — …')).toEqual([]));
});

test('stripMp3Header removes the ID3 tag and the length frame', () => {
  const frame = (body: string) => Buffer.concat([Buffer.from([0xff, 0xf3, 0x84, 0xc4]), Buffer.from(body.padEnd(40, '\0'))]);
  const id3 = Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\x05', 'latin1'), Buffer.from('abcde')]);
  expect(stripMp3Header(Buffer.concat([id3, frame('Info'), frame('one'), frame('two')]))).toEqual(Buffer.concat([frame('one'), frame('two')]));
  expect(stripMp3Header(frame('one'))).toEqual(frame('one'));
});
