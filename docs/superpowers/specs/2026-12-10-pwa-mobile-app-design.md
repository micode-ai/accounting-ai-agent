# eKsięgowy AI as an installable mobile web app (PWA) — design

Date: 2026-12-10 · Status: draft, awaiting approval

## Intent

Users should be able to use the product from a phone like an app: install it to the
home screen, open it straight into the AI chat, get notifications from the app itself,
and do what the Telegram bot does today (AI chat + receipt photo → expense) inside the app.
Constraint from the owner: **no new pages and no heavy rework** of the existing web app.

## Goals

1. Installable on Android (Chrome) and iOS (Safari "Add to Home Screen"), desktop Chrome/Edge too.
2. Installed app opens on `/chat`, standalone window, proper icons/splash.
3. Web Push notifications — first use case: the existing daily tax-deadline reminders.
4. Receipt photo → OCR → "Add as expense" from the existing chat input (parity with the bot).

## Non-goals

- App Store / Google Play listing (Capacitor wrapper) — possible later on top of this.
- Offline use of the app's features (chat, wFirma) — only an offline fallback screen.
- Replacing or changing the Telegram bot. It stays as is.
- New notification types beyond tax reminders (the plumbing should allow them, but none added now).

## Anti-goals

- Service worker caching that serves stale HTML/JS after a deploy, or caches API responses
  (user financial data must never sit in a SW cache).
- Breaking SEO/landing behaviour: middleware, sitemap, locale routing must not change for crawlers.
- Push prompts on page load — permission is asked only from an explicit user action.

## Current state (findings)

- `packages/web/src/app/manifest.ts` exists: `display: standalone`, `start_url: '/'`, single SVG icon.
- `layout.tsx` icons are SVG only (apple icon too) — iOS needs a PNG apple-touch-icon.
- No service worker, no push code anywhere.
- User-facing notifications = `TaxDeadlineReminderService` (hourly tick, once/day at TAX_REMINDER_HOUR,
  Redis day-dedup), iterating `TelegramLink` rows with `reminderEnabled`; per-link `reminderLeadDays`.
- Receipt OCR exists only in `OcrFlowHandler` (Telegram): `receiptOCRService.extractFromImage` →
  Redis-cached `ParsedReceipt` → `createExpenseFromParsedReceipt`. OpenAI-only (user's key).
  The web has no photo upload and no OCR endpoint.
- Auth token is in `localStorage`; API client in `lib/api/api-client.ts`.
- Profile modal already has `TelegramLinkSection` — natural spot for a notifications section.
- Web middleware matcher already skips paths with a dot (`sw.js`, icons) and `/api`.

## Approaches considered

- **A. PWA + Web Push (chosen).** Manifest/icons, a hand-written service worker, standard Web Push
  (VAPID) from the API, OCR button in the chat. No new pages. iOS push only for installed app, iOS ≥ 16.4.
- B. Capacitor native wrapper — store presence and native push, but store accounts/review/separate
  builds: the "heavy rework" the owner wants to avoid. Can be layered on A later.
- C. Manifest only, notifications stay in Telegram — cheapest, but no in-app notifications and no
  photo → expense in the app.

Owner picked A.

## Design

### 1. Installability (web)
- `manifest.ts`: `start_url: '/chat?source=pwa'`, `scope: '/'`, `id: '/chat'`, PNG icons 192/512
  (`purpose: any`) + 512 maskable, keep the SVG. Add `shortcuts`: "New chat" → `/chat`.
- PNG icons generated from `public/logo.svg` and committed to `public/icons/`.
- `layout.tsx`: `apple` icon → `/icons/apple-touch-icon.png` (180×180),
  `appleWebApp: { capable: true, title: SITE_NAME, statusBarStyle: 'default' }`.
- Small "Install app" entry in `HeaderUserMenu`: uses `beforeinstallprompt` on Chromium; on iOS
  Safari (not standalone) shows a one-line hint "Share → Add to Home Screen". Hidden when already
  running standalone.

### 2. Service worker (web)
- Plain `public/sw.js` (no next-pwa / workbox dependency), registered from a client component
  mounted in the root layout, production only.
- Responsibilities: `push` → `showNotification`; `notificationclick` → focus an existing window or
  open the URL from the payload; `fetch` → network-only, with a tiny cached offline page for
  failed **navigation** requests only. No caching of `/_next`, API or HTML responses.
- Served with `Cache-Control: no-cache` (next.config headers) so updates are picked up;
  `skipWaiting` + `clients.claim`.

### 3. Web Push (api)
- Dependency: `web-push`. Env: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
  (mailto of the company). Push is disabled (endpoints return 503 / sender no-ops) if unset.
- Prisma model `PushSubscription`: id, userId (FK User, cascade), endpoint (unique), p256dh, auth,
  userAgent, createdAt, lastUsedAt. One user → many devices.
- Prisma `User` (or a small prefs model): `pushRemindersEnabled Boolean @default(true)`,
  `pushReminderLeadDays Int @default(3)` — mirrors the Telegram link fields, independent of Telegram.
- Routes (`/api/push`, auth required): `GET /vapid-public-key`, `POST /subscriptions`
  (upsert by endpoint, Zod-validated), `DELETE /subscriptions` (by endpoint), `POST /test`
  (sends a test notification to the caller's devices), `GET/PATCH /preferences`.
- `PushNotificationService.sendToUser(userId, {title, body, url, tag})`: sends to all subscriptions,
  deletes subscriptions on 404/410, logs other errors. Payload contains no financial data beyond what
  the Telegram reminder already shows (deadline names/dates).
- `TaxDeadlineReminderService`: today `tick()` returns early when the Telegram bot is not
  initialized, and the service lives in `services/telegram-bot/`. Push must work without the bot
  (*decided by Claude*): move the scheduler to `services/notifications/`, run the Telegram loop
  only when the bot is initialized, and the push loop whenever VAPID is configured. Push loop:
  users with ≥1 push subscription and `pushRemindersEnabled`, same deadline matching, short
  notification ("VAT-7 due in 3 days") with `url: '/chat'`. Same Redis day-dedup covers both
  channels. A user with both Telegram and push gets both (each channel has its own toggle).

### 4. Notifications UI (web)
- New `PushNotificationsSection` inside the existing Profile modal, next to `TelegramLinkSection`:
  enable/disable on this device (asks permission on click), lead-days select, "Send test" button,
  iOS hint when not installed. i18n pl/en/ru.

### 5. Receipt photo in chat
- `ChatInput`: 📷 button → `<input type="file" accept="image/*" capture="environment">`
  (camera on phones, file picker on desktop). Client downsizes to ~2000px JPEG before upload.
- API: `POST /api/ocr/receipt` (multipart, auth, size limit ~8 MB, rate-limited like the bot) →
  returns `{ ocrId, markdown }`; `POST /api/ocr/receipt/:ocrId/expense` → creates the expense,
  returns markdown. Parsed receipt cached in Redis under `web:ocr:{userId}:{ocrId}`, 10 min TTL.
- The shared logic (credential check, OCR, Redis cache, expense creation) is extracted from
  `OcrFlowHandler` into a channel-neutral `ReceiptExpenseService`; the Telegram handler calls it too,
  so behaviour stays identical.
- Chat shows the result card as an assistant-style message with "Add as expense" / "Cancel" buttons;
  the card and its outcome are appended to the active conversation so they are visible in history
  and to the AI ("I added receipt X as an expense").

### 6. Login and language in the installed app (*decided by Claude*)
- iOS gives a home-screen app its own storage, so users sign in once more after installing.
  Accepted; no auth changes. Google sign-in uses the existing `@react-oauth/google` popup flow,
  which must be verified on iOS standalone and Android during implementation; if it fails there,
  that is reported back rather than reworking OAuth (email/password login still works).
- Language: `start_url` is unprefixed (Polish shell), but `LocaleContext` switches to the
  signed-in user's `user.locale`, so the app UI follows the profile language. Push texts use
  `user.locale`. Middleware stays untouched.

### 7. Receipts in shared conversations (*decided by Claude*)
- The 📷 button works in any conversation the user can write to. The expense is created in the
  **uploader's** wFirma account (same credentials the AI tools use for that user). In a shared org
  chat the receipt card is visible to the members like any other message — the same visibility
  rule as everything else in shared chats. The `/expense` endpoint checks that the `ocrId`
  belongs to the caller (Redis key includes userId).

## Constraints

- Next.js 15 App Router, existing middleware must keep working; no new routes under `app/`.
- iOS: push only in installed PWA on iOS/iPadOS ≥ 16.4; `capture` attribute is fine on iOS.
- OCR remains OpenAI-only (user key); others get the existing "add OpenAI key" message.
- `tsc` memory note: keep LangChain tool typings as they are.

## Left to the builder

- Exact icon generation tool (sharp script or one-off), offline page wording/design.
- Whether lead-days/prefs live on `User` or a tiny `NotificationPreference` model.
- How the OCR card is stored in the conversation (message metadata vs plain markdown).
- Test split: unit tests for push service + ReceiptExpenseService, API route tests, a Playwright
  check that `/manifest.webmanifest` and `/sw.js` are served.
