# Pulse — mock paid audio-call app

Node/TypeScript backend (in-memory store) + React Native (Expo) client. Media is mocked.
**The server is the source of truth for balance and billing**; the client only displays what the server returns.

## Run

```bash
# 1. backend
cd backend && npm install && npm run dev     # http://localhost:3000
npm test                                      # run the tests
node scripts/e2e.mjs                          # ~2 min real-time smoke test vs. running server

The client is an Expo (React Native) app created with `create-expo-app` (blank TypeScript template); the app code is in `mobile/App.tsx` and `mobile/api.ts`.

# 2. client (new terminal)
cd mobile && npm install
# PowerShell:  $env:EXPO_PUBLIC_API_URL="http://<YOUR-COMPUTER-LAN-IP>:3000"
# Mac/Linux:   export EXPO_PUBLIC_API_URL=http://<YOUR-COMPUTER-LAN-IP>:3000
npx expo start
# scan the QR code with Expo Go. Android emulator: use http://10.0.2.2:3000
```

## Test accounts (seeded)
- Caller `+910000000001`, balance starts at ₹0
- Listener "Asha", id `asha` (auto-accepts)

## How to top up
In the app press **Top up ₹5**, or:
```bash
curl -X POST localhost:3000/wallet/topups -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"amount":5}'
```
OTP is mocked: it's printed in the server log and returned as `dev_code` (dev only, disabled when `NODE_ENV=production`). Expires in 5 min, single-use, 5 attempts.

## API
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | /auth/otp/request | `{phone}` | returns `dev_code` in dev |
| POST | /auth/otp/verify | `{phone, code}` | returns `{token}` (Bearer) |
| GET | /wallet | | `{balance}` |
| POST | /wallet/topups | `{amount}` | integer 1..10000; optional `Idempotency-Key` header |
| GET | /listeners | | |
| POST | /calls | `{listener_id}` | 201 new, 200 if caller already has an active call (double-tap safe), 402 if balance < ₹1 |
| GET | /calls/:id | | server-side elapsed + balance |
| POST | /calls/:id/heartbeat | | every ~15s |
| POST | /calls/:id/end | | idempotent |

Call view: `{id, status, elapsed_seconds, billed_minutes, balance, end_reason}`.

## Billing rules (documented choices)
- **First minute is debited on connect**, so the caller never gets a free minute.
- Minute *n* is due when elapsed ≥ (n−1)×60s: 0–59s ⇒ ₹1, 61s ⇒ ₹2.
- Charges derive from **server time**, not heartbeat count → two heartbeats in one minute bill once. A `callId:minute` key is a second guard against double debit.
- If the next minute is due and balance < ₹1, the call ends at the paid-through boundary (`balance_exhausted`); balance never goes negative. The caller is never cut off during a minute they paid for.
- A 1s server sweeper settles calls so they end at zero even if the client disappears.
- Money is integer rupees.

## Concurrency
Handlers are synchronous on one Node thread, so each operation is atomic. With a real DB, each handler would be one transaction with a unique `(call_id, minute)` constraint on debits.
