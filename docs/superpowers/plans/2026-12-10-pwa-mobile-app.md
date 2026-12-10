# PWA Mobile App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make eKsięgowy AI installable as a mobile/desktop web app with Web Push tax reminders and receipt-photo → expense in the existing chat, without new pages.

**Architecture:** Manifest + PNG icons + a hand-written, non-caching `public/sw.js` on the Next.js side. Express API gains a `PushSubscription` model, a `PushNotificationService` (web-push/VAPID), `/api/push` routes, a channel-neutral tax reminder scheduler, and `/api/ocr/receipt` routes backed by a `ReceiptExpenseService` extracted from the Telegram OCR handler. UI additions live in existing components only (HeaderUserMenu, ApiCredentialsModal, ChatInput, MessageBubble).

**Tech Stack:** Next.js 15 / React 19 / Tailwind / React Query (web); Express / Prisma / Redis / Zod / multer / `web-push` (api); Jest + supertest; Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-pwa-mobile-app-design.md`

## Global Constraints

- No new routes under `packages/web/src/app/`. `src/middleware.ts` is not modified.
- Service worker never caches `/_next/*`, `/api/*`, or HTML; only a tiny offline page for failed navigations.
- `sw.js` served with `Cache-Control: no-cache`; SW uses `skipWaiting()` + `clients.claim()`; registered in production only.
- Notification permission is requested only from an explicit click, never on load.
- Push is disabled when `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` are unset: `/api/push/vapid-public-key` → 503, sender is a no-op.
- Push payload carries only deadline names/dates (same as Telegram reminder); `url: '/chat'`.
- Push reminders run even when the Telegram bot is not initialized.
- Receipt OCR stays OpenAI-only (user's key); other providers get the existing `noApiKey` text.
- Receipt upload: images only, max 8 MB; Redis key `web:ocr:{userId}:{ocrId}`, TTL 600 s.
- Expense goes to the uploader's wFirma; only the uploader can add/cancel their receipt card.
- All new user-visible strings in pl, en, ru (`packages/web/src/i18n/locales/*.json`, API `src/i18n`).
- Keep LangChain tool typings as they are (`(tool as any)`), do not retype.
- Commit messages carry no attribution lines (repo hook rejects them).

## Review Focus

1. **Double tap on "Add as expense"** (slow mobile network) → exactly one wFirma expense. Pinned in Task 8 (`claim` via `redis.getDel`) and Task 9 route test.
2. **Dead device subscriptions** (app uninstalled, 404/410 from push service) → subscription deleted, other devices still get the push, scheduler keeps going. Pinned in Task 5.
3. **Another org member taps the buttons on a shared-chat receipt card** → buttons hidden for them, API returns 404 for their `ocrId`. Pinned in Task 9 and Task 11.
4. **Non-image or oversized upload** (PDF, 20 MB photo) → 400/413 with a localized message, no OCR call. Pinned in Task 9.
5. **Permission denied / iOS Safari not installed** → section shows the state and the "Add to Home Screen" hint, never re-prompts in a loop. Pinned in Task 10.

---

### Task 1: Installability — icons, manifest, Apple meta

**Files:**
- Create: `packages/web/scripts/generate-pwa-icons.mjs` (one-off, uses `sharp` from devDependencies if present, otherwise add it as devDependency)
- Create: `packages/web/public/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` (180×180)
- Modify: `packages/web/src/app/manifest.ts`
- Modify: `packages/web/src/app/layout.tsx` (metadata `icons`, add `appleWebApp`)
- Test: `packages/web/src/app/__tests__/manifest.test.ts`

**Interfaces:**
- Produces: icon paths `/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/icon-maskable-512.png`, `/icons/apple-touch-icon.png` (used by Task 2 notifications as `icon`/`badge`).

- [ ] **Step 1: Write the failing test**

```ts
import manifest from '../manifest';
test('manifest is installable and opens the chat', () => {
  const m = manifest();
  expect(m.start_url).toBe('/chat?source=pwa');
  expect(m.id).toBe('/chat');
  expect(m.scope).toBe('/');
  expect(m.display).toBe('standalone');
  const sizes = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`);
  expect(sizes).toEqual(expect.arrayContaining(['192x192:any', '512x512:any', '512x512:maskable']));
  expect(m.shortcuts?.[0]?.url).toBe('/chat');
});
```

- [ ] **Step 2: Run** `npm test --workspace=@accounting-ai-agent/web -- manifest` — Expected: FAIL.
- [ ] **Step 3: Generate icons** from `public/logo.svg` (maskable variant: logo at ~70% on `#2563eb` background) and commit the PNGs; update `manifest.ts` (keep SVG icon too, add `shortcuts: [{ name: 'New chat', url: '/chat' }]`); in `layout.tsx` set `icons.apple` to `/icons/apple-touch-icon.png` and `appleWebApp: { capable: true, title: SITE_NAME, statusBarStyle: 'default' }`.
- [ ] **Step 4: Run** the test — Expected: PASS. Run `npx tsc --noEmit -p packages/web` — Expected: no errors.
- [ ] **Step 5: Commit** `feat(pwa): installable manifest, PNG icons and Apple web-app meta`

### Task 2: Service worker + registration + offline page

**Files:**
- Create: `packages/web/public/sw.js`
- Create: `packages/web/public/offline.html` (static, trilingual one-liner, inline styles)
- Create: `packages/web/src/components/pwa/ServiceWorkerRegistrar.tsx`
- Modify: `packages/web/src/app/layout.tsx` (mount registrar inside body)
- Modify: `packages/web/next.config.*` (`headers()` for `/sw.js`: `Cache-Control: no-cache, no-store, must-revalidate`, `Service-Worker-Allowed: /`)
- Test: `packages/web/src/components/pwa/__tests__/ServiceWorkerRegistrar.test.tsx`, `packages/web/tests/e2e/pwa.spec.ts`

**Interfaces:**
- Produces: `registerServiceWorker(): Promise<ServiceWorkerRegistration | null>` exported from `ServiceWorkerRegistrar.tsx` (Task 10 awaits `navigator.serviceWorker.ready`).
- Push payload contract consumed by `sw.js`: `{ title: string; body: string; url?: string; tag?: string }`.

- [ ] **Step 1: Write failing tests**
  - Jest: `registers /sw.js with scope "/" when NODE_ENV=production` (mock `navigator.serviceWorker.register`, expect called with `('/sw.js', { scope: '/' })`); `does nothing when serviceWorker is unsupported or NODE_ENV!=production`.
  - Playwright `pwa.spec.ts`: `GET /manifest.webmanifest` → 200 with `start_url` `/chat?source=pwa`; `GET /sw.js` → 200, header `cache-control` contains `no-cache`; `GET /offline.html` → 200.
- [ ] **Step 2: Run** jest for the file — Expected: FAIL.
- [ ] **Step 3: Implement.** `sw.js`: `install` → cache only `/offline.html` (cache name `offline-v1`) + `skipWaiting()`; `activate` → delete other caches + `clients.claim()`; `fetch` → only for `request.mode === 'navigate'`: `fetch(request).catch(() => caches.match('/offline.html'))`, everything else untouched (no `respondWith`); `push` → parse JSON payload, `showNotification(title, { body, tag, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url } })`; `notificationclick` → close, focus an existing same-origin client and `navigate(url)` or `clients.openWindow(url ?? '/chat')`.
- [ ] **Step 4: Run** jest — PASS; run `npm run test:e2e -- pwa.spec.ts` from `packages/web` against a production build (`next build && next start`) — PASS.
- [ ] **Step 5: Commit** `feat(pwa): non-caching service worker with push handling and offline fallback`

### Task 3: "Install app" entry in the user menu

**Files:**
- Create: `packages/web/src/hooks/useInstallPrompt.ts`
- Modify: `packages/web/src/components/layout/HeaderUserMenu.tsx`
- Modify: `packages/web/src/i18n/locales/{pl,en,ru}.json` (`pwa.install`, `pwa.iosHint` = "Tap Share → Add to Home Screen" localized)
- Test: `packages/web/src/hooks/__tests__/useInstallPrompt.test.ts`

**Interfaces:**
- Produces: `useInstallPrompt(): { canPrompt: boolean; isIosSafari: boolean; isStandalone: boolean; promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> }` (Task 10 reuses `isIosSafari`/`isStandalone`).

- [ ] **Step 1: Write failing tests:** `captures beforeinstallprompt and exposes canPrompt`; `promptInstall calls the deferred prompt and returns its outcome`; `isStandalone true when matchMedia('(display-mode: standalone)') matches or navigator.standalone`; `isIosSafari true for iPhone Safari UA, false for CriOS`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** hook; in `HeaderUserMenu` render an item only when `!isStandalone && (canPrompt || isIosSafari)`; for iOS the item shows `pwa.iosHint` inline instead of prompting.
- [ ] **Step 4: Run** — PASS; `tsc --noEmit` clean.
- [ ] **Step 5: Commit** `feat(pwa): install app entry in user menu`

### Task 4: Prisma — push subscriptions and push reminder prefs

**Files:**
- Modify: `packages/api/prisma/schema.prisma`
- Create: `packages/api/prisma/migrations/20261210000000_add_push_subscriptions/migration.sql` (via `prisma migrate dev --create-only`, then review)

**Interfaces:**
- Produces:
```prisma
model PushSubscription {
  id         String   @id @default(uuid()) @db.Uuid
  userId     String   @map("user_id") @db.Uuid
  endpoint   String   @unique
  p256dh     String
  auth       String
  userAgent  String?  @map("user_agent")
  createdAt  DateTime @default(now()) @map("created_at")
  lastUsedAt DateTime? @map("last_used_at")
  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
  @@map("push_subscriptions")
}
// on User:
pushRemindersEnabled Boolean @default(true) @map("push_reminders_enabled")
pushReminderLeadDays Int     @default(3)    @map("push_reminder_lead_days")
pushSubscriptions    PushSubscription[]
```
(Match the existing `@map` naming convention in `schema.prisma`; if `User` fields are not snake-mapped, follow what's there.)

- [ ] **Step 1:** Edit schema; run `npm run prisma:generate` — Expected: success.
- [ ] **Step 2:** `npx prisma migrate dev --create-only --name add_push_subscriptions` (local docker DB); check the SQL only adds the table, index and two `ALTER TABLE users ADD COLUMN ... DEFAULT` statements.
- [ ] **Step 3:** `npx tsc --noEmit -p packages/api` — clean.
- [ ] **Step 4: Commit** `feat(push): PushSubscription model and push reminder preferences`

### Task 5: PushNotificationService

**Files:**
- Modify: `packages/api/package.json` (add `web-push`, `@types/web-push`)
- Create: `packages/api/src/services/notifications/push-notification.service.ts`, `push-notification.instance.ts`
- Modify: `packages/api/.env.example` (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT with a note: generate via `npx web-push generate-vapid-keys`)
- Test: `packages/api/src/services/notifications/__tests__/push-notification.service.test.ts`

**Interfaces:**
- Consumes: `prisma.pushSubscription` (Task 4).
- Produces:
```ts
export interface PushPayload { title: string; body: string; url?: string; tag?: string }
export interface SubscriptionInput { endpoint: string; keys: { p256dh: string; auth: string }; userAgent?: string }
class PushNotificationService {
  isEnabled(): boolean;
  getPublicKey(): string | null;
  subscribe(userId: string, sub: SubscriptionInput): Promise<void>;      // upsert by endpoint, reassigns userId
  unsubscribe(userId: string, endpoint: string): Promise<void>;          // deletes only if owned by userId
  sendToUser(userId: string, payload: PushPayload): Promise<{ sent: number; removed: number }>;
}
export const pushNotificationService: PushNotificationService;
```
Constructor takes `{ sender?: typeof webpush, env?: NodeJS.ProcessEnv }` for tests.

- [ ] **Step 1: Write failing tests:** `isEnabled false and sendToUser returns {sent:0,removed:0} without calling sender when VAPID env missing`; `sends to every subscription of the user`; `deletes subscription on 404 and 410 and keeps going`; `logs but keeps subscription on 500`; `updates lastUsedAt on success`; `unsubscribe does not delete another user's endpoint`.
- [ ] **Step 2: Run** `npx jest push-notification` — FAIL.
- [ ] **Step 3: Implement** (`webpush.setVapidDetails` once in constructor when enabled; `sendNotification(sub, JSON.stringify(payload), { TTL: 24*3600 })`; use `Promise.allSettled`).
- [ ] **Step 4: Run** — PASS; tsc clean.
- [ ] **Step 5: Commit** `feat(push): web-push notification service with dead-subscription cleanup`

### Task 6: `/api/push` routes

**Files:**
- Create: `packages/api/src/routes/push.routes.ts`
- Modify: `packages/api/src/index.ts` (`app.use('/api/push', pushRoutes)` next to the other routes)
- Test: `packages/api/src/routes/__tests__/push.routes.test.ts` (supertest, mock `authenticate` and the service like `tts.routes.trace.test.ts` does)

**Interfaces:**
- Consumes: `pushNotificationService` (Task 5).
- Produces (all `authenticate`; responses `{ success: true, data }` like other routes):
  - `GET /api/push/vapid-public-key` → `{ publicKey }` or 503 `{ success:false, error:'push_disabled' }`
  - `POST /api/push/subscriptions` body `SubscriptionInput` (Zod: endpoint `https://` URL ≤ 2048, keys non-empty) → 201
  - `DELETE /api/push/subscriptions` body `{ endpoint }` → 204
  - `POST /api/push/test` → `{ sent }` (localized title/body by `user.locale`), rate-limited `rateLimiter({ windowMs: 60_000, max: 5 })`
  - `GET /api/push/preferences` → `{ enabled, leadDays, devices: number }`; `PATCH /api/push/preferences` body `{ enabled?: boolean; leadDays?: 1|3|7 }`

- [ ] **Step 1: Write failing tests:** 503 when disabled; 400 on non-https endpoint / missing keys; 201 subscribe passes `req.user.id`; PATCH rejects `leadDays: 5`; preferences returns device count.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; tsc clean.
- [ ] **Step 5: Commit** `feat(push): subscription, preferences and test-notification endpoints`

### Task 7: Channel-neutral tax reminder scheduler

**Files:**
- Move: `packages/api/src/services/telegram-bot/tax-deadline-reminder.service.ts` → `packages/api/src/services/notifications/tax-deadline-reminder.service.ts` (`git mv`), same for `.instance.ts`
- Modify: `packages/api/src/services/telegram-bot/index.ts` (stop exporting it), `packages/api/src/index.ts` (import from `./services/notifications`)
- Create: `packages/api/src/services/notifications/index.ts`
- Test: `packages/api/src/services/notifications/__tests__/tax-deadline-reminder.service.test.ts`

**Interfaces:**
- Consumes: `TelegramBotService.isInitialized()/sendProactiveMessage()`, `PushNotificationService.isEnabled()/sendToUser()`.
- Produces: `new TaxDeadlineReminderService(telegramBotService, pushNotificationService)`; public `start()`, `stop()`, and `runDaily(now: Date): Promise<void>` (extracted from `tick` after the hour + Redis dedup checks, for tests).

- [ ] **Step 1: Write failing tests:** `tick sends push reminders when Telegram bot is not initialized`; `skips Telegram loop when bot not initialized`; `push loop only for users with pushRemindersEnabled and ≥1 subscription, using pushReminderLeadDays`; `push payload is {title, body, url:'/chat', tag:'tax-<yyyy-mm-dd>'} in user.locale`; `skips both loops when neither channel is available`; `one Redis day key dedups both channels`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**: `tick` returns early only if `!telegram.isInitialized() && !push.isEnabled()`; reuse deadline matching for both loops (extract `matchingDeadlines(leadDays, locale): TaxDeadline[]`); push title/body: short form `"{name} — {date}"` list, localized "in N days".
- [ ] **Step 4: Run** this test + existing telegram-bot tests — PASS; tsc clean.
- [ ] **Step 5:** Update `CLAUDE.md` service line for TaxDeadlineReminderService (Telegram + Web Push, `services/notifications/`). **Commit** `refactor(reminders): channel-neutral tax reminder scheduler with web push`

### Task 8: ReceiptExpenseService (extract from OcrFlowHandler)

**Files:**
- Create: `packages/api/src/services/ocr/receipt-expense.service.ts`, `receipt-expense.instance.ts`
- Modify: `packages/api/src/services/telegram-bot/ocr-flow-handler.ts` (delegate; Telegram-specific UI stays)
- Test: `packages/api/src/services/ocr/__tests__/receipt-expense.service.test.ts`; existing `telegram-bot/__tests__/ocr-flow-handler.test.ts` must stay green unchanged in behaviour

**Interfaces:**
- Produces:
```ts
type RecognizeResult =
  | { ok: true; ocrId: string; parsed: ParsedReceipt; markdown: string }
  | { ok: false; reason: 'no_openai_key' | 'recognize_failed' };
class ReceiptExpenseService {
  recognize(opts: { userId: string; cacheKeyPrefix: string; image: Buffer; mimeType: string; locale: Locale }): Promise<RecognizeResult>;
  // cacheKeyPrefix e.g. `telegram:ocr:${tgUserId}` / `web:ocr:${userId}`; stores `${prefix}:${ocrId}` TTL 600s
  claim(cacheKey: string): Promise<ParsedReceipt | null>;   // redis.getDel — atomic, second caller gets null
  release(cacheKey: string, parsed: ParsedReceipt): Promise<void>; // re-store on failed create so user can retry
  createExpense(opts: { userId: string; parsed: ParsedReceipt; locale: Locale }): Promise<{ markdown: string }>;
  cancel(cacheKey: string): Promise<void>;
}
```
Constructor deps: `{ wfirmaFactory?, enrichmentService?, cacheService? }` (same as OcrFlowHandler today).

- [ ] **Step 1: Write failing tests:** `recognize returns no_openai_key when provider is not openai`; `recognize caches parsed receipt under prefix:ocrId with TTL 600`; `claim returns parsed once and null on second call`; `createExpense throws localized cannotResolveSeller message`; `release re-stores the receipt`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, then switch `OcrFlowHandler.handlePhoto/handleAdd/handleCancel` to it (handleAdd uses `claim` instead of get+del; on failure `release`).
- [ ] **Step 4: Run** both test files — PASS; tsc clean.
- [ ] **Step 5: Commit** `refactor(ocr): channel-neutral ReceiptExpenseService shared by Telegram`

### Task 9: `/api/ocr/receipt` routes + conversation messages

**Files:**
- Create: `packages/api/src/routes/ocr.routes.ts`
- Modify: `packages/api/src/index.ts` (`app.use('/api/ocr', ocrRoutes)`)
- Modify: `packages/api/src/types/ai-chat.types.ts` (`MessageMetadata.receipt?: { ocrId: string; ownerId: string; status: 'pending' | 'added' | 'cancelled' | 'expired' }`)
- Modify: `packages/api/src/services/ai-chat/conversation-repository.ts` (add `appendMessages(conversationId: string, messages: ChatMessage[]): Promise<void>` and `updateMessageMetadata(conversationId: string, messageId: string, patch: Partial<MessageMetadata>): Promise<void>`)
- Test: `packages/api/src/routes/__tests__/ocr.routes.test.ts`

**Interfaces:**
- Consumes: `ReceiptExpenseService` (Task 8), `ConversationRepository.findAuthorized`.
- Produces (all `authenticate`, `rateLimiter({ windowMs: 60_000, max: 10 })`):
  - `POST /api/ocr/receipt` multipart: `image` (multer memoryStorage, `limits.fileSize = 8*1024*1024`, `image/*` only), `conversationId` (uuid, required, must pass `findAuthorized`), `locale` (`pl|en|ru`, default user.locale). Appends a user message `📷` (localized "Receipt photo") and an assistant message with the OCR markdown + `metadata.receipt {ocrId, ownerId: userId, status:'pending'}`. → `{ ocrId, messageId, markdown }`. Errors: 400 `invalid_file`, 413 `file_too_large`, 422 `no_openai_key` / `recognize_failed` (localized `message` in body).
  - `POST /api/ocr/receipt/:ocrId/expense` body `{ conversationId, messageId }` → claims `web:ocr:{userId}:{ocrId}`; 404 `expired` if null (and sets card status `expired`); on success sets status `added`, appends assistant message with the expense markdown → `{ markdown }`; on wFirma error `release`s and returns 502 with localized message.
  - `POST /api/ocr/receipt/:ocrId/cancel` body `{ conversationId, messageId }` → status `cancelled`, 204.

- [ ] **Step 1: Write failing tests:** `rejects application/pdf with 400`; `rejects >8MB with 413`; `404 when conversation not authorized`; `appends user + assistant messages with receipt metadata`; `second concurrent /expense call gets 404 and only one expense is created`; `another user's ocrId returns 404` (key is namespaced by caller's userId); `wFirma failure releases the receipt and returns 502`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; tsc clean.
- [ ] **Step 5: Commit** `feat(ocr): receipt photo → expense endpoints for the web chat`

### Task 10: Push notifications section (web)

**Files:**
- Create: `packages/web/src/lib/api/push.ts` (follow `lib/api/telegram.ts` pattern)
- Create: `packages/web/src/hooks/usePushNotifications.ts`
- Create: `packages/web/src/components/profile/PushNotificationsSection.tsx`
- Modify: `packages/web/src/components/profile/ApiCredentialsModal.tsx` (render right after `<TelegramLinkSection …/>`)
- Modify: `packages/web/src/i18n/locales/{pl,en,ru}.json` (`push.*` keys)
- Test: `packages/web/src/hooks/__tests__/usePushNotifications.test.ts`, `packages/web/src/components/profile/__tests__/PushNotificationsSection.test.tsx`

**Interfaces:**
- Consumes: `/api/push/*` (Task 6), `useInstallPrompt` (Task 3), SW registration (Task 2).
- Produces: `usePushNotifications(): { status: 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on' | 'disabled-server'; enable(): Promise<void>; disable(): Promise<void>; sendTest(): Promise<void>; prefs: { enabled: boolean; leadDays: 1|3|7; devices: number } | undefined; updatePrefs(p): Promise<void> }`.

- [ ] **Step 1: Write failing tests:** `status is needs-install on iOS Safari not standalone`; `status is denied when Notification.permission === 'denied' and enable() does not call requestPermission`; `enable() requests permission only when called, subscribes with applicationServerKey from API, POSTs subscription`; `disable() unsubscribes and DELETEs endpoint`; `status disabled-server on 503`; section renders hint text for needs-install and a lead-days select (1/3/7) for on.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (VAPID key base64url → `Uint8Array`). **Step 4: Run** — PASS; tsc + lint clean.
- [ ] **Step 5: Commit** `feat(push): notifications section in settings`

### Task 11: Receipt photo button and receipt card in chat (web)

**Files:**
- Create: `packages/web/src/lib/api/ocr.ts`
- Create: `packages/web/src/lib/image/downscale.ts` (`downscaleImage(file: File, maxSide = 2000, quality = 0.85): Promise<Blob>` → JPEG via canvas / `createImageBitmap`)
- Create: `packages/web/src/components/chat/ReceiptActions.tsx`
- Modify: `packages/web/src/components/chat/ChatInput.tsx` (new optional prop `onReceiptPhoto?: (file: File) => void`; 📷 button + hidden `<input type="file" accept="image/*" capture="environment">`)
- Modify: `packages/web/src/components/chat/ChatContainer.tsx` (wire upload: ensure a conversation exists via `createConversation`, call API, then `queryClient.invalidateQueries({ queryKey: ['conversation', id] })`)
- Modify: `packages/web/src/components/chat/MessageBubble.tsx` (render `<ReceiptActions>` when `metadata.receipt?.status === 'pending' && metadata.receipt.ownerId === currentUser.id`)
- Modify: `packages/web/src/i18n/locales/{pl,en,ru}.json` (`chat.receipt.*`)
- Test: `packages/web/src/components/chat/__tests__/ReceiptActions.test.tsx`, `ChatInput.test.tsx` (add case), Storybook story for ChatInput with the button

**Interfaces:**
- Consumes: `/api/ocr/receipt*` (Task 9), `MessageMetadata.receipt` shape (Task 9).
- Produces: `uploadReceipt(conversationId: string, blob: Blob, locale: Locale): Promise<{ ocrId: string; messageId: string; markdown: string }>`, `addReceiptExpense(ocrId, { conversationId, messageId })`, `cancelReceipt(ocrId, {...})`.

- [ ] **Step 1: Write failing tests:** `ChatInput shows camera button only when onReceiptPhoto is passed and calls it with the chosen file`; `ReceiptActions disables both buttons after first click (no double submit)`; `ReceiptActions shows expired text on 404`; `MessageBubble hides actions for a different ownerId`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; show an inline "Recognizing…" pending bubble while uploading; errors render the API's localized `message`.
- [ ] **Step 4: Run** — PASS; `npm run build --filter=@accounting-ai-agent/web` succeeds.
- [ ] **Step 5: Commit** `feat(chat): receipt photo → expense from the chat input`

### Task 12: Docs, env, and on-device verification

**Files:**
- Modify: `CLAUDE.md` (Key Services: PushNotificationService, ReceiptExpenseService; Key Patterns: PWA/SW rules; Environment: VAPID_*)
- Create: `docs/PWA_AND_PUSH.md` (how to install on iOS/Android, VAPID key generation, prod env, iOS limitations, how to test push)

- [ ] **Step 1:** Write docs; `npm run build` and `npm run test` at repo root — Expected: all pass.
- [ ] **Step 2:** Manual check on a deployed preview (HTTPS required): Android Chrome install prompt → opens `/chat`; enable push → "Send test" arrives; iPhone (iOS ≥ 16.4) Add to Home Screen → sign in (email + Google) → enable push → test arrives; 📷 → camera → card → Add as expense creates one wFirma expense. Record results (incl. Google sign-in outcome on iOS standalone) in the PR description.
- [ ] **Step 3: Commit** `docs(pwa): install, push and receipt-photo documentation`
