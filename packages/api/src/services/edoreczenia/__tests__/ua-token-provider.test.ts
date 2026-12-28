import forge from 'node-forge';
import jwt from 'jsonwebtoken';
import { EDoreczeniaTokenProvider } from '../ua-token-provider';

const keys = forge.pki.rsa.generateKeyPair(2048);
const privateKeyPem = forge.pki.privateKeyToPem(keys.privateKey);
const publicKeyPem = forge.pki.publicKeyToPem(keys.publicKey);

const IAM = 'https://int-ow.example/auth/realms/EDOR';
const ADE = 'AE:PL-97075-47631-STVJH-19';

function make(postForm: jest.Mock, now: () => number) {
  return new EDoreczeniaTokenProvider({
    iamBaseUrl: IAM,
    adeAddress: ADE,
    systemName: 'eksiegowyai',
    privateKeyPem,
    now,
    postForm,
  });
}

describe('EDoreczeniaTokenProvider', () => {
  it('signs an RFC 7523 assertion with iss/sub = <ADE>.SYSTEM.<name>', () => {
    const p = make(jest.fn(), () => 1_700_000_000_000);
    const decoded = jwt.verify(p.buildAssertion(), publicKeyPem, { algorithms: ['RS256'], audience: IAM, clockTimestamp: 1_700_000_000 }) as jwt.JwtPayload;
    expect(decoded.iss).toBe(`${ADE}.SYSTEM.eksiegowyai`);
    expect(decoded.sub).toBe(decoded.iss);
    expect(decoded.iat).toBe(1_700_000_000);
    expect(decoded.nbf).toBe(1_700_000_000);
    expect(decoded.exp).toBeGreaterThan(decoded.iat as number);
    expect(decoded.jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('posts the jwt-bearer client_credentials form with login_hint=ADE.<address> (Załącznik 1a §4.3)', async () => {
    const post = jest.fn().mockResolvedValue({ access_token: 'T1', expires_in: 300 });
    const p = make(post, () => 1_700_000_000_000);
    await expect(p.getToken()).resolves.toBe('T1');
    const [url, form] = post.mock.calls[0] as [string, URLSearchParams];
    expect(url).toBe(`${IAM}/protocol/openid-connect/token?login_hint=${encodeURIComponent(`ADE.${ADE}`)}`);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    expect(form.get('client_assertion')).toBeTruthy();
  });

  it('reuses a valid token and fetches a new one only after expiry (minus margin)', async () => {
    let now = 1_700_000_000_000;
    const post = jest
      .fn()
      .mockResolvedValueOnce({ access_token: 'T1', expires_in: 300 })
      .mockResolvedValueOnce({ access_token: 'T2', expires_in: 300 });
    const p = make(post, () => now);
    expect(await p.getToken()).toBe('T1');
    now += 200_000;
    expect(await p.getToken()).toBe('T1');
    expect(post).toHaveBeenCalledTimes(1);
    now += 80_000; // 280s: inside the 30s safety margin of a 300s token
    expect(await p.getToken()).toBe('T2');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight request between concurrent callers', async () => {
    let resolve!: (v: { access_token: string; expires_in: number }) => void;
    const post = jest.fn().mockReturnValue(new Promise((r) => { resolve = r; }));
    const p = make(post, () => 1_700_000_000_000);
    const a = p.getToken();
    const b = p.getToken();
    resolve({ access_token: 'T', expires_in: 300 });
    expect(await Promise.all([a, b])).toEqual(['T', 'T']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('throws when IAM returns no access_token and allows a retry', async () => {
    const post = jest.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ access_token: 'T', expires_in: 300 });
    const p = make(post, () => 1_700_000_000_000);
    await expect(p.getToken()).rejects.toThrow(/no access_token/);
    await expect(p.getToken()).resolves.toBe('T');
  });
});
