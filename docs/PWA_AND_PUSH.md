# PWA, Web Push and receipt photo

eKsięgowy AI is an installable PWA. It adds Web Push tax-deadline reminders and a receipt photo → expense flow in the web chat.

## Installing

- **Android (Chrome):** open the site, accept the install prompt (or menu → Install app). It starts on `/chat`.
- **iOS (Safari, iOS 16.4+):** Share → Add to Home Screen. Open the app from the home screen icon.
- **Desktop (Chrome/Edge):** install icon in the address bar.

The service worker (`packages/web/public/sw.js`) caches nothing except `/offline.html`, shown when a navigation fails offline. It is registered in production builds only. HTTPS is required.

## Web Push

### VAPID keys

```bash
npx web-push generate-vapid-keys
```

Set them in the deploy env file that Docker Compose reads on the server — `.env.production` next to `docker-compose.prod.yml` (`scripts/deploy.sh` runs `docker compose --env-file .env.production`), or the staging env file for `docker-compose.staging.yml`:

```
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@example.com   # example placeholder: use a real contact address
```

Both compose files pass `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` through to the `api` container (`${VAR:-}`, empty when unset). The CI deploy job does not write the env file from GitHub secrets (it SSHes in and runs `scripts/deploy.sh`), so there are no GitHub secrets to add: edit the env file on the server, then redeploy (or `docker compose ... up -d api`) so the container picks them up.

If any is unset, push is disabled (the "Push notifications" section stays visible in the UI with the hint "Push notifications are not available on the server right now." and no Enable button; `GET /api/push/vapid-public-key` returns 503 `push_disabled`). Keys must stay stable: rotating them invalidates every existing subscription and users must re-enable push.

### Migration

On deploy, apply `20261210000000_add_push_subscriptions` (`prisma migrate deploy`).

### Behaviour

- Users enable push in the "Push notifications" section of the "Manage API Credentials" modal (user menu, below the Telegram section) (permission is requested only on that click) and can send a test notification (`POST /api/push/test`, rate-limited).
- `TaxDeadlineReminderService` sends deadline reminders over Telegram and Web Push; each channel runs when available. Expired subscriptions (404/410) are removed automatically.

### iOS limitations

- Push works only in the installed app (Home Screen), iOS 16.4 or later; not in a Safari tab.
- The installed app has storage separate from Safari: the user must sign in again.

## Receipt photo in chat

The camera button in the chat input uploads a photo (`POST /api/ocr/receipt`); the chat shows a receipt card. "Add as expense" creates a wFirma expense; "Cancel" discards it. Card status: `pending → added | cancelled | expired` (parsed data lives 10 minutes in Redis). Transitions are guarded, so a double tap creates only one expense.

## Manual device checklist (HTTPS preview/prod)

- [ ] Android Chrome: install prompt appears, installed app starts on `/chat`.
- [ ] Android: enable push in the "Push notifications" section (user menu, "Manage API Credentials", below Telegram), press Send test, notification arrives.
- [ ] iOS >= 16.4: Add to Home Screen, open from the icon.
- [ ] iOS standalone: sign in with email; sign out; sign in with Google. Record whether Google works in standalone.
- [ ] iOS: enable push, Send test arrives.
- [ ] iOS: tapping Enable shows the system notification permission prompt immediately (no silent failure); after allowing, status turns on.
- [ ] Sign out on a device with push on: a Send test from the same account on another device no longer reaches this one.
- [ ] Camera button, take receipt photo, card appears, Add as expense creates exactly one wFirma expense.
- [ ] Double tap on Add as expense does not create a duplicate.
