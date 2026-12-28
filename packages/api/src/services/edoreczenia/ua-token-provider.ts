import { randomUUID } from 'crypto';
import axios from 'axios';
import jwt from 'jsonwebtoken';

export interface TokenProviderOptions {
  /** IAM realm URL, e.g. https://int-ow.edoreczenia.gov.pl/auth/realms/EDOR */
  iamBaseUrl: string;
  /** The mailbox address (ADE), e.g. AE:PL-97075-47631-STVJH-19 */
  adeAddress: string;
  /** The name given to the system when it was added in the mailbox's Moduł uprawnień. */
  systemName: string;
  privateKeyPem: string;
  /** Injectable for tests. */
  now?: () => number;
  postForm?: (url: string, form: URLSearchParams) => Promise<{ access_token: string; expires_in: number }>;
}

/** Re-use a token until this many seconds before it expires. */
const EXPIRY_MARGIN_SECONDS = 30;
/** Lifetime of the signed assertion itself (the gov example uses ~10 min; keep it short). */
const ASSERTION_TTL_SECONDS = 300;

/**
 * OAuth2 client_credentials with a signed JWT assertion (RFC 7523), as required by the
 * e-Doręczenia IAM (gov "Załącznik 1a", chapter 4): the system signs a JWT with the private
 * key of the certificate issued via Moduł uprawnień, exchanges it for a short-lived (5 min)
 * access token and sends that as `Authorization: Bearer` to UA API / SE API.
 *
 * The guide asks integrators NOT to request a new token while a previously issued one is
 * still valid, so the token is cached and concurrent callers share one in-flight request.
 */
export class EDoreczeniaTokenProvider {
  private cached: { token: string; expiresAtMs: number } | null = null;
  private inflight: Promise<string> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: TokenProviderOptions) {
    this.now = opts.now ?? Date.now;
  }

  get tokenUrl(): string {
    return `${this.opts.iamBaseUrl.replace(/\/$/, '')}/protocol/openid-connect/token`;
  }

  /** iss/sub of the assertion: `<ADE>.SYSTEM.<systemName>`. */
  get clientId(): string {
    return `${this.opts.adeAddress}.SYSTEM.${this.opts.systemName}`;
  }

  buildAssertion(): string {
    const iat = Math.floor(this.now() / 1000);
    return jwt.sign(
      {
        aud: this.opts.iamBaseUrl,
        iss: this.clientId,
        sub: this.clientId,
        iat,
        nbf: iat,
        exp: iat + ASSERTION_TTL_SECONDS,
        jti: randomUUID(),
      },
      this.opts.privateKeyPem,
      { algorithm: 'RS256' }
    );
  }

  async getToken(): Promise<string> {
    if (this.cached && this.now() < this.cached.expiresAtMs) return this.cached.token;
    if (!this.inflight) {
      this.inflight = this.fetchToken().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async fetchToken(): Promise<string> {
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: this.buildAssertion(),
    });
    // The hint carries the `ADE.` prefix (Załącznik 1a §4.3: login_hint=ADE.AE:PL-…), while
    // iss/sub use the bare address.
    const url = `${this.tokenUrl}?login_hint=${encodeURIComponent(`ADE.${this.opts.adeAddress}`)}`;
    const post =
      this.opts.postForm ??
      (async (u: string, f: URLSearchParams) => {
        const res = await axios.post(u, f.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 30_000,
        });
        return res.data as { access_token: string; expires_in: number };
      });
    const data = await post(url, form);
    if (!data?.access_token) throw new Error('e-Doręczenia IAM returned no access_token');
    this.cached = {
      token: data.access_token,
      expiresAtMs: this.now() + Math.max(0, (data.expires_in ?? 0) - EXPIRY_MARGIN_SECONDS) * 1000,
    };
    return data.access_token;
  }
}
