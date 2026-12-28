/**
 * Strażnik e-Doręczeń — INT spike (Task 1 GATE, throwaway; not imported by the app).
 *
 * Purpose: validate, against the government INT (test) environment, the three risky
 * operations the whole feature depends on, and — most importantly — answer the
 * load-bearing legal question: does listing/reading a message via the API legally
 * *receive* it and start the fikcja-doręczenia clock?
 *
 * Auth is NOT mTLS: per the gov integration guide (Załącznik 1a, ch. 4) the system signs a JWT
 * (RFC 7523) with the certificate's private key, exchanges it at the IAM token endpoint
 * (client_credentials + jwt-bearer) and calls UA API with `Authorization: Bearer <token>`.
 *
 * Prerequisites (manual — see spec §6.1 and Załącznik 1a/1c/4b):
 *   1. INT access granted (Załącznik 2b request), test ADE created.
 *   2. Generate a keypair + PKCS#10 CSR (openssl by hand is fine for the spike):
 *        openssl req -new -newkey rsa:2048 -nodes \
 *          -keyout edor-int.key -out edor-int.csr -subj "/CN=<your-ADE-address>"
 *   3. On https://int.edoreczenia.gov.pl/ add a system in the mailbox's "Moduł uprawnień",
 *      choose "żądanie certyfikatu" (NOT "kwalifikowany środek uwierzytelniający"), upload
 *      edor-int.csr and remember the system name you typed (EDOR_INT_SYSTEM_NAME).
 *
 * Run:
 *   cd packages/api
 *   EDOR_INT_BASE_URL=https://uaapi-int-ow.poczta-polska.pl/api/v3 \
 *   EDOR_INT_IAM_URL=https://int-ow.edoreczenia.gov.pl/auth/realms/EDOR \
 *   EDOR_INT_KEY_PATH=./edor-int.key \
 *   EDOR_INT_ADE=<your-ADE-address> \
 *   EDOR_INT_SYSTEM_NAME=<system-name-from-step-3> \
 *   EDOR_INT_SE_BASE_URL=https://int-ow.edoreczenia.gov.pl/api/se/v4 \
 *   npx tsx scripts/edoreczenia-int-spike.ts [--read]
 *
 * Without --read the script only LISTS (format=metadata, which per uaapi_3.0.8.2.yaml does not
 * open anything) and fetches evidences. With --read it also OPENS the newest incoming letter
 * (format=full) and then lists + fetches evidences again, so a receipt evidence or status change
 * caused by the API read shows up in the before/after output. Run it from 46.225.23.232 (the only
 * IP unblocked for INT).
 *
 * Paths and fields follow uaapi_3.0.8.2.yaml and se_api_v.4.0.5.yaml
 * (int.edoreczenia.gov.pl/dokumentacja, Pliki_yaml), the same ones ua-api-client.ts uses.
 */

import 'dotenv/config';
import fs from 'fs';
import axios, { AxiosInstance } from 'axios';
import { EDoreczeniaTokenProvider } from '../src/services/edoreczenia/ua-token-provider';

interface Env {
  baseUrl: string;
  iamUrl: string;
  keyPath: string;
  ade: string;
  systemName: string;
  seBaseUrl?: string;
  read: boolean;
}

function readEnv(): Env {
  const missing: string[] = [];
  const need = (k: string) => {
    const v = process.env[k];
    if (!v) missing.push(k);
    return v ?? '';
  };
  const env: Env = {
    baseUrl: need('EDOR_INT_BASE_URL'),
    iamUrl: need('EDOR_INT_IAM_URL'),
    keyPath: need('EDOR_INT_KEY_PATH'),
    ade: need('EDOR_INT_ADE'),
    systemName: need('EDOR_INT_SYSTEM_NAME'),
    seBaseUrl: process.env.EDOR_INT_SE_BASE_URL,
    read: process.argv.includes('--read'),
  };
  if (missing.length) {
    console.error(`\n❌ Missing required env vars: ${missing.join(', ')}`);
    console.error('   See the header of this file for the full run command.\n');
    process.exit(1);
  }
  return env;
}

function makeClient(baseURL: string, tokens: EDoreczeniaTokenProvider): AxiosInstance {
  const http = axios.create({
    baseURL,
    timeout: 30_000,
    // Do not throw on non-2xx — we want to inspect every status/body for the spike.
    validateStatus: () => true,
  });
  http.interceptors.request.use(async (config) => {
    config.headers.set('Authorization', `Bearer ${await tokens.getToken()}`);
    return config;
  });
  return http;
}

function stamp(): string {
  return new Date().toISOString();
}

async function step<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  console.log(`\n──────── ${label} @ ${stamp()} ────────`);
  try {
    const out = await fn();
    return out;
  } catch (e) {
    const err = e as { response?: { status?: number; data?: unknown }; message?: string };
    console.error(`✖ ${label} failed:`, err.response?.status ?? '', JSON.stringify(err.response?.data ?? err.message, null, 2));
    return undefined;
  }
}

function dump(label: string, res: { status: number; data: unknown }): void {
  console.log(`${label} → HTTP ${res.status}`);
  console.log(JSON.stringify(res.data, null, 2));
}

async function main() {
  const env = readEnv();
  console.log('e-Doręczenia INT spike');
  console.log('  base URL:', env.baseUrl);
  console.log('  IAM URL:', env.iamUrl);
  console.log('  ADE:', env.ade);
  console.log('  started:', stamp());

  const tokens = new EDoreczeniaTokenProvider({
    iamBaseUrl: env.iamUrl,
    adeAddress: env.ade,
    systemName: env.systemName,
    privateKeyPem: fs.readFileSync(env.keyPath, 'utf8'),
  });
  await step('(0) AUTH — signed-JWT client_credentials token', async () => {
    const t = await tokens.getToken();
    console.log(`token OK (${t.length} chars, client id ${tokens.clientId})`);
  });
  const ua = makeClient(env.baseUrl, tokens);

  const box = `/${encodeURIComponent(env.ade).replace(/%3A/gi, ':')}`;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const brief = (m: any) => ({
    messageId: m?.messageMetadata?.messageId,
    from: m?.messageMetadata?.from?.eDeliveryAddress,
    subject: m?.messageMetadata?.subject,
    eventDate: m?.messageMetadata?.eventDate,
    opened: m?.messageControlData?.opened,
    status: m?.messageControlData?.status,
    daysToReceive: m?.messageControlData?.daysToReceive,
    messageType: m?.messageControlData?.messageType,
  });

  const list = async (label: string) =>
    step(`${label} LIST ${box}/messages?format=metadata`, async () => {
      const res = await ua.get(`${box}/messages`, { params: { format: 'metadata', limit: 20 } });
      console.log(`HTTP ${res.status}, total=${res.data?.total}`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      console.table((res.data?.messages ?? []).map(brief));
      return res;
    });
  const evidences = async (label: string, id: string) =>
    step(`${label} EVIDENCES ${box}/messages/${id}/evidences`, async () => {
      const res = await ua.get(`${box}/messages/${encodeURIComponent(id)}/evidences`);
      dump('EVIDENCES', res);
      return res;
    });

  // (A) LIST — envelope metadata only; must NOT open anything.
  const before = await list('(A)');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const incoming = ((before?.data?.messages ?? []) as any[]).find(
    (m) => m?.messageControlData?.messageType === 'Message' && m?.messageMetadata?.from?.eDeliveryAddress !== env.ade
  );
  const id: string | undefined = incoming?.messageMetadata?.messageId;

  if (!id) {
    console.log('\n(B–D) skipped — no incoming letter in the box. Send a test letter to the ADE first.');
  } else {
    await evidences('(B) before read:', id);
    if (!env.read) {
      console.log(`\n(C) READ skipped — rerun with --read to open ${id} and compare before/after.`);
    } else {
      // (C) READ — format=full: per the spec this opens the letter.
      await step(`(C) READ ${box}/messages/${id}?format=full`, async () => {
        const res = await ua.get(`${box}/messages/${encodeURIComponent(id)}`, { params: { format: 'full' } });
        dump('READ', res);
        return res;
      });
      // (D) AFTER — did the read flip opened/status or create a receipt evidence?
      await list('(D) after read:');
      await evidences('(D) after read:', id);
    }
  }

  // (E) SE API — the gov sample call (bae_search) to confirm the same token works there.
  if (env.seBaseUrl) {
    const se = makeClient(env.seBaseUrl, tokens);
    await step('(E) SE POST /search/bae_search', async () => {
      const res = await se.post('/search/bae_search', { senderEda: env.ade, recipientEdas: [env.ade] });
      dump('SE', res);
      return res;
    });
  } else {
    console.log('\n(E) skipped — set EDOR_INT_SE_BASE_URL to test SE API.');
  }

  console.log(`\n════════ ANSWER THESE IN THE FINDINGS DOC ════════`);
  console.log(`  1. Does the signed-JWT token exchange work end-to-end with the issued certificate?  (onboarding feasibility)`);
  console.log(`  2. Did the --read run flip opened/status or add a receipt evidence (compare B with D)?`);
  console.log(`     → decides the autoReceive default: stays 'off' unless reading is proven not to receive.`);
  console.log(`  3. Do the real responses match uaapi_3.0.8.2.yaml as mapped in ua-api-client.ts?`);
  console.log(`  4. Rate limits / fair-use caps that constrain a 15-min poll?`);
  console.log(`\n  Verify Q2 by observing the mailbox state / UPD timestamps in the gov panel BEFORE and`);
  console.log(`  AFTER each call above — the API body alone will not tell you the legal status.`);
  console.log(`  finished: ${stamp()}\n`);
}

main().catch((e) => {
  console.error('SPIKE CRASHED:', (e as { response?: { data?: unknown } })?.response?.data ?? e);
  process.exit(1);
});
