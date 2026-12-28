import axios, { AxiosInstance } from 'axios';
import { UAMessageSummary, UAMessageContent } from './types';

export interface UAApiClientOptions {
  baseUrl: string;
  /** The mailbox address (ADE) the system was authorised for, e.g. AE:PL-12345-67890-ABCDE-12. */
  adeAddress: string;
  /** Supplies the short-lived OAuth2 access token (signed-JWT client_credentials). */
  tokenProvider: { getToken(): Promise<string> };
}

/** Page size for the mailbox listing (the API allows 1..2000, default 20). */
const PAGE_SIZE = 100;
/** Safety stop: never walk more than this many pages in one poll. */
const MAX_PAGES = 50;

type Json = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/** The ADE goes into the path; keep its colon readable, escape everything else. */
function pathSegment(value: string): string {
  return encodeURIComponent(value).replace(/%3A/gi, ':');
}

/** Sender label: company name, else the person's name, else the sender ADE. */
function senderName(from: Json): string | null {
  const c = obj(from.contributor);
  const company = [str(c.companyName), str(c.companyNameContinued)].filter(Boolean).join(' ');
  if (company) return company;
  const person = [str(c.firstName), str(c.lastName)].filter(Boolean).join(' ');
  return person || str(from.eDeliveryAddress);
}

/**
 * REST client for UA API v3 (spec: uaapi_3.0.8.2.yaml from int.edoreczenia.gov.pl/dokumentacja).
 * Authenticates with a Bearer access token from the token provider (RFC 7523 signed JWT,
 * see ua-token-provider.ts). All UA API wire-format knowledge lives in this file.
 *
 * Fikcja doręczenia: the spec defines "opened" as fetching a message by id in format `full`
 * or `fullExtended`. The listing therefore always uses `format=metadata`, which does not open
 * anything; only `receiveMessage` opens a letter, and the poller calls it only when the user
 * turned autoReceive on. Whether opening also counts as legal receipt is still unconfirmed by
 * COI (INT ticket 6264537), hence autoReceive defaults to off.
 */
export class UAApiClient {
  private readonly http: AxiosInstance;
  private readonly tokenProvider: UAApiClientOptions['tokenProvider'];
  private readonly ade: string;

  constructor(opts: UAApiClientOptions) {
    this.tokenProvider = opts.tokenProvider;
    this.ade = opts.adeAddress;
    this.http = axios.create({ baseURL: opts.baseUrl, timeout: 30_000 });
  }

  private async authHeaders(): Promise<{ Authorization: string }> {
    return { Authorization: `Bearer ${await this.tokenProvider.getToken()}` };
  }

  /** Incoming letters in the mailbox, envelope metadata only (does not open them). */
  async listMessages(): Promise<UAMessageSummary[]> {
    const out: UAMessageSummary[] = [];
    for (let page = 0, offset = 0; page < MAX_PAGES; page++) {
      const res = await this.http.get(`/${pathSegment(this.ade)}/messages`, {
        headers: await this.authHeaders(),
        params: { format: 'metadata', offset, limit: PAGE_SIZE },
      });
      const messages = (Array.isArray(res.data?.messages) ? res.data.messages : []) as Json[];
      for (const m of messages) {
        const summary = this.toSummary(m);
        if (summary) out.push(summary);
      }
      offset += messages.length;
      const total = typeof res.data?.total === 'number' ? res.data.total : offset;
      if (messages.length === 0 || offset >= total) break;
    }
    return out;
  }

  private toSummary(m: Json): UAMessageSummary | null {
    const control = obj(m.messageControlData);
    const meta = obj(m.messageMetadata);
    const from = obj(meta.from);
    const messageId = str(meta.messageId);
    if (!messageId) return null;
    // Only real letters: no evidences, stubs or mass-message group headers.
    if (control.messageType !== undefined && control.messageType !== 'Message') return null;
    // Only incoming: the listing also contains what this box sent.
    if (str(from.eDeliveryAddress) === this.ade) return null;

    // eventDate = when the letter reached the box (A1/H.PN evidence): the fikcja clock start.
    const when = str(meta.eventDate) ?? str(meta.submissionDate) ?? str(meta.timestamp);
    return {
      messageId,
      senderName: senderName(from),
      subject: str(meta.subject),
      receivedAt: when ? new Date(when) : new Date(),
      opened: control.opened === true,
      daysToReceive: typeof control.daysToReceive === 'number' ? control.daysToReceive : null,
    };
  }

  /**
   * Opens (reads) one letter: text body and attachment metadata (format=full, no file
   * contents). Returns null while the box is still preparing the message (202 MessagePending);
   * the caller retries on the next poll.
   */
  async receiveMessage(messageId: string): Promise<UAMessageContent | null> {
    const res = await this.http.get(`/${pathSegment(this.ade)}/messages/${encodeURIComponent(messageId)}`, {
      headers: await this.authHeaders(),
      params: { format: 'full' },
    });
    if (res.status === 202) return null;
    const m = obj(Array.isArray(res.data) ? res.data[0] : res.data);
    const attachments = ((Array.isArray(m.attachments) ? m.attachments : []) as Json[]).map((a) => {
      const fm = obj(obj(a.file).fileMetadata);
      return {
        filename: str(fm.filename) ?? 'attachment',
        mimeType: str(fm.contentType) ?? 'application/octet-stream',
        sizeBytes: typeof fm.size === 'number' ? fm.size : 0,
      };
    });
    return {
      messageId: str(obj(m.messageMetadata).messageId) ?? messageId,
      bodyText: typeof m.textBody === 'string' ? m.textBody : '',
      attachments,
    };
  }
}
