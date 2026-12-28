import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import {
  GooglePlayApiError,
  GooglePlayPublisherClient,
  minorToPriceMicros,
  parseServiceAccount,
  ANDROID_PUBLISHER_SCOPE,
} from '../google-play-publisher.client';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = {
  client_email: 'play-reporter@project.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  token_uri: 'https://oauth2.googleapis.com/token',
};

const json = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, statusText: '', json: async () => body }) as unknown as Response;

const body = {
  originalPreTaxAmount: { priceMicros: '12190000', currency: 'PLN' },
  originalTaxAmount: { priceMicros: '2800000', currency: 'PLN' },
  transactionTime: '2026-12-15T10:00:00.000Z',
  recurringTransaction: { externalTransactionToken: 't', externalSubscription: { subscriptionType: 'RECURRING' as const } },
  userTaxAddress: { regionCode: 'PL' },
};

describe('parseServiceAccount', () => {
  it('accepts base64 JSON and raw JSON, rejects garbage', () => {
    const raw = JSON.stringify(key);
    expect(parseServiceAccount(Buffer.from(raw).toString('base64'))?.client_email).toBe(key.client_email);
    expect(parseServiceAccount(raw)?.client_email).toBe(key.client_email);
    expect(parseServiceAccount('not-base64-json')).toBeNull();
    expect(parseServiceAccount(Buffer.from('{"client_email":"x"}').toString('base64'))).toBeNull();
    expect(parseServiceAccount(undefined)).toBeNull();
  });
});

describe('minorToPriceMicros', () => {
  it('multiplies minor units by 10 000', () => {
    expect(minorToPriceMicros(1499)).toBe('14990000');
    expect(minorToPriceMicros(0)).toBe('0');
    expect(() => minorToPriceMicros(-1)).toThrow();
    expect(() => minorToPriceMicros(1.5)).toThrow();
  });
});

describe('GooglePlayPublisherClient', () => {
  it('signs an RS256 assertion, caches the token and posts the transaction', async () => {
    const fetchMock = jest.fn(async (url: string, _init?: Parameters<typeof fetch>[1]) =>
      url === key.token_uri ? json(200, { access_token: 'at-1', expires_in: 3600 }) : json(200, {})
    );
    let now = 1_000_000;
    const client = new GooglePlayPublisherClient(key, fetchMock as unknown as typeof fetch, () => now);

    await client.createExternalTransaction('pl.eksiegowyai.twa', 'inv_in_1', body);
    now += 30 * 60_000;
    await client.createExternalTransaction('pl.eksiegowyai.twa', 'inv_in_2', body);

    const tokenCalls = fetchMock.mock.calls.filter(([url]) => url === key.token_uri);
    expect(tokenCalls).toHaveLength(1);
    const form = new URLSearchParams(String(tokenCalls[0][1]!.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const claims = jwt.verify(form.get('assertion')!, publicKey.export({ type: 'spki', format: 'pem' }).toString(), {
      algorithms: ['RS256'],
      ignoreExpiration: true, // the test clock starts at 1970
    }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ iss: key.client_email, scope: ANDROID_PUBLISHER_SCOPE, aud: key.token_uri });

    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/pl.eksiegowyai.twa/externalTransactions?externalTransactionId=inv_in_1'
    );
    expect(init!.method).toBe('POST');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer at-1');
    expect(JSON.parse(String(init!.body))).toEqual(body);
  });

  it('refreshes the token near expiry', async () => {
    let n = 0;
    const fetchMock = jest.fn(async (url: string) =>
      url === key.token_uri ? json(200, { access_token: `at-${++n}`, expires_in: 3600 }) : json(200, {})
    );
    let now = 0;
    const client = new GooglePlayPublisherClient(key, fetchMock as unknown as typeof fetch, () => now);
    await client.createExternalTransaction('p', 'a', body);
    now += 56 * 60_000;
    await client.createExternalTransaction('p', 'b', body);
    expect(fetchMock.mock.calls.filter(([url]) => url === key.token_uri)).toHaveLength(2);
  });

  it('treats 409 ALREADY_EXISTS on create as success', async () => {
    const fetchMock = jest.fn(async (url: string) =>
      url === key.token_uri
        ? json(200, { access_token: 'at', expires_in: 3600 })
        : json(409, { error: { status: 'ALREADY_EXISTS', message: 'exists' } })
    );
    const client = new GooglePlayPublisherClient(key, fetchMock as unknown as typeof fetch);
    await expect(client.createExternalTransaction('p', 'inv_1', body)).resolves.toEqual({ alreadyExisted: true });
  });

  it('throws a GooglePlayApiError with status for other errors', async () => {
    const fetchMock = jest.fn(async (url: string) =>
      url === key.token_uri
        ? json(200, { access_token: 'at', expires_in: 3600 })
        : json(403, { error: { status: 'PERMISSION_DENIED', message: 'no access' } })
    );
    const client = new GooglePlayPublisherClient(key, fetchMock as unknown as typeof fetch);
    const error = await client.createExternalTransaction('p', 'inv_1', body).catch((e) => e);
    expect(error).toBeInstanceOf(GooglePlayApiError);
    expect(error).toMatchObject({ httpStatus: 403, googleStatus: 'PERMISSION_DENIED' });
    expect(error.message).not.toContain('Bearer');
  });

  it('posts refunds to the :refund endpoint of the original transaction', async () => {
    const fetchMock = jest.fn(async (url: string) =>
      url === key.token_uri ? json(200, { access_token: 'at', expires_in: 3600 }) : json(200, {})
    );
    const client = new GooglePlayPublisherClient(key, fetchMock as unknown as typeof fetch);
    await client.refundExternalTransaction('pl.eksiegowyai.twa', 'inv_in_1', { refundTime: '2026-12-16T00:00:00Z', fullRefund: {} });
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/pl.eksiegowyai.twa/externalTransactions/inv_in_1:refund'
    );
  });
});
