# Strażnik e-Doręczeń: INT spike findings

Status: **paper reconciliation done (2026-12-28), live INT run pending.**

## INT access

- Request (Załącznik 2b, signed PDF) granted on 2026-12-28 under COI ticket 6264537.
- Only `46.225.23.232` (the prod VPS) is unblocked. Checked from there: `int.edoreczenia.gov.pl` 200,
  `/dokumentacja` 200, IAM `…/realms/EDOR/.well-known/openid-configuration` 200,
  `uaapi-int-ow.poczta-polska.pl/api/v3/` 401 without a token (expected).
- New INT tickets go only through ITSM Atmosfera (`pomoc.coi.gov.pl`).
- Test Profil Zaufany accounts were issued (credentials live in the ticket, not in the repo).
  The SMS code on INT is always `11111111`.
- COI forwarded the request to biznes.gov.pl for the business mailbox (ticket 6295793); they
  send the VPN configuration by e-mail and the VPN password by SMS.

## Sources

From `int.edoreczenia.gov.pl/dokumentacja` (reachable only from the IP above):
`uaapi_3.0.8.2.yaml`, `se_api_v.4.0.5.yaml`, `signedJWT.json` (Postman sample),
Załącznik 1a v1.9.8 (integration guide), 1c (adding an external system), 4b (ADE for
non-public entities), 4c (adding a system for a KRS company), `scenariusze_EZD.pdf`.

## Authentication (Załącznik 1a §4, signedJWT.json)

- JWT claims: `iss` = `sub` = `<ADE>.SYSTEM.<system name>` (bare ADE, e.g.
  `AE:PL-97075-47631-STVJH-19.SYSTEM.RAMER`), `aud` = `https://int-ow.edoreczenia.gov.pl/auth/realms/EDOR`,
  `iat`, `nbf`, `exp`, `jti` (UUIDv4). RS256 with the certificate's private key. Host clock must be NTP-synced.
- Token request: `POST …/protocol/openid-connect/token?login_hint=ADE.<ADE>`. The hint carries an
  `ADE.` prefix; `iss`/`sub` do not. **We sent the bare ADE as the hint; fixed.**
- Access token lives 5 min on INT and PROD; do not request a new one while the old one is valid.
- In the Moduł uprawnień pick "żądanie certyfikatu" for a CSR upload. INT certificates are free;
  on PROD a non-public entity must use a purchased qualified certificate.

## UA API v3 (uaapi_3.0.8.2.yaml)

| Need | Call | Notes |
|---|---|---|
| List letters | `GET /{ADE}/messages?format=metadata&offset&limit` | `limit` 1..2000; response `{ messages: Message[], total }` |
| Read a letter | `GET /{ADE}/messages/{id}?format=full` | 200 → `Message[]`; 202 → `{ status }` (still preparing) |
| One attachment | `GET /{ADE}/messages/{id}/attachments/{attachmentId}` | not used yet |
| Evidences | `GET /{ADE}/messages/{id}/evidences` | receipt proofs, used by the spike |

Mapping used in `ua-api-client.ts`:

- `messageMetadata.messageId` → `messageId`
- `messageMetadata.from.contributor.companyName` (else first + last name, else `from.eDeliveryAddress`) → `senderName`
- `messageMetadata.subject` → `subject`
- `messageMetadata.eventDate` (else `submissionDate`, else `timestamp`) → `receivedAt`
- `messageControlData.opened` / `daysToReceive` → `opened` / `daysToReceive`
- Kept only: `messageControlData.messageType === 'Message'` and `from.eDeliveryAddress !== own ADE`
- Read: `textBody` → `bodyText`; `attachments[].file.fileMetadata.{filename, contentType, size}` → attachment metadata

## Fikcja doręczenia

- The spec defines "opened" as fetching a message by id in format `full` or `fullExtended`. So
  listing with `format=metadata` opens nothing. The client never lists in any other format.
- COI's answer (2026-12-16): unread correspondence under fikcja rules counts as delivered on the
  day after 14 days from arrival in the ADE. Whether an API read is a formal receipt (with a
  receipt evidence) is **unconfirmed**; COI passed the question on. `autoReceive` stays `false`.
- With `autoReceive=false` the poller now also stores the 14-day fikcja deadline for each new
  letter (before, an unread letter got no deadline, so no reminder could fire before fikcja).

## Still to verify live (run `scripts/edoreczenia-int-spike.ts` from 46.225.23.232)

1. Token exchange with the issued certificate and system name.
2. Real list/read payloads match the mapping above (ADE in the path with an unescaped colon).
3. `--read` run: compare evidences and `opened`/`status` before and after. A new receipt evidence
   or status change after the read means an API read receives the letter.
4. Rate limits that would constrain a 15-minute poll.

Not yet answered by COI: UA API v3 access for a non-public entity needs extra confirmation;
registering one system for many clients (each with their own ADE) on PROD.
