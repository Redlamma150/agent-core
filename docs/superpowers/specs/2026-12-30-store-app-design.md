# M35: the store app, through Yuval (phase 7)

Rafael on 2026-12-30: the system will go to the app stores through Yuval, to work from the phone and not only through the server. Approved with the full plan.

- Capacitor 9 shell around the same web app (`app/capacitor.config.ts`); native projects are generated on a Mac (`npx cap add`, Node 24+), not in this repo yet.
- `app/src/lib/server.ts`: `isNative`, the core address store, `url()` for every request, demo mode store. `app/src/lib/demo.ts`: sample answers for every screen.
- Pairing: `Pairing` (6 digits, 10 minutes, single use, 5 tries) in `src/api/mobile.ts`; `POST /pair/start` (local only, returns the bind addresses), `POST /pair` (the only route without the token).
- CORS for the app origins only, answered before auth.
- Native push: table `native_push_tokens`, `POST /push/native`, `POST /push/native/remove`, `GET /push/native`; `NativePushService` sends through FCM HTTP v1 with a service account (`FCM_SERVICE_ACCOUNT_FILE`), signing its own RS256 assertion; stale tokens are removed. `attachPush` sends the same short texts to web and native.
- App: login with address and code, token fallback, demo mode; native notification registration and tap to open; Settings card "לחבר טלפון" on the computer.
- Handover: `docs/mobile/YUVAL.md`, `store-listing.md`, `privacy.md`.
- Tests: `tests/mobile.test.ts`, app helper tests.
