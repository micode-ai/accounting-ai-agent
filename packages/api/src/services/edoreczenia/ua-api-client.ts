import axios, { AxiosInstance } from 'axios';
import { UAMessageSummary, UAMessageContent } from './types';

export interface UAApiClientOptions {
  baseUrl: string;
  /** Supplies the short-lived OAuth2 access token (signed-JWT client_credentials). */
  tokenProvider: { getToken(): Promise<string> };
}

/**
 * Thin REST client for UA API v3. Authenticates with a Bearer access token obtained by
 * the token provider (RFC 7523 signed JWT, signed with the private key of the certificate
 * issued via Moduł uprawnień) — NOT mTLS; see ua-token-provider.ts.
 *
 * ⚠️ PLACEHOLDER FIELD NAMES: the request paths (`/messages`,
 * `/messages/:id`) and response field names (`messages`, `messageId`,
 * `senderName`, `subject`, `receivedDate`, `hasAttachments`, `body`,
 * `attachments[].contentBase64`, ...) are provisional. Replace them with the
 * exact ones from the Task 1 INT spike findings doc
 * (docs/superpowers/specs/2026-07-15-edoreczenia-spike-findings.md) before
 * going near PROD. All UA API wire-format knowledge is deliberately isolated
 * to this one file so the reconciliation is a single-file change.
 */
export class UAApiClient {
  private readonly http: AxiosInstance;
  private readonly tokenProvider: UAApiClientOptions['tokenProvider'];

  constructor(opts: UAApiClientOptions) {
    this.tokenProvider = opts.tokenProvider;
    this.http = axios.create({ baseURL: opts.baseUrl, timeout: 30_000 });
  }

  private async authHeaders(): Promise<{ Authorization: string }> {
    return { Authorization: `Bearer ${await this.tokenProvider.getToken()}` };
  }

  async listMessages(): Promise<UAMessageSummary[]> {
    const res = await this.http.get('/messages', { headers: await this.authHeaders() });
    const raw = (res.data?.messages ?? []) as Array<Record<string, unknown>>;
    return raw.map((m) => ({
      messageId: String(m.messageId),
      senderName: (m.senderName as string) ?? null,
      subject: (m.subject as string) ?? null,
      receivedAt: new Date(m.receivedDate as string),
      hasAttachments: Boolean(m.hasAttachments),
    }));
  }

  async receiveMessage(messageId: string): Promise<UAMessageContent> {
    const res = await this.http.get(`/messages/${encodeURIComponent(messageId)}`, {
      headers: await this.authHeaders(),
    });
    const d = res.data ?? {};
    const attachments = ((d.attachments ?? []) as Array<Record<string, unknown>>).map((a) => {
      const content = Buffer.from(String(a.contentBase64 ?? ''), 'base64');
      return {
        filename: String(a.filename ?? 'attachment'),
        mimeType: String(a.mimeType ?? 'application/octet-stream'),
        sizeBytes: content.length,
        content,
      };
    });
    return { messageId: String(d.messageId ?? messageId), bodyText: String(d.body ?? ''), attachments };
  }
}
