# NOTES

## Key design decisions
1. Billing is a pure function of server time (`settle`), not a counter of heartbeats → idempotent by construction.
2. First minute debited on connect; call ends at the boundary of the last paid minute (no overdraft, no cut-off mid-paid-minute).
3. One active call per caller → start-call double-tap returns the same call. Client also has a synchronous guard.
4. In-memory store with an injectable clock, so tests are deterministic and need no sleeping.
5. Client shows only server values (elapsed/balance), polling once a second; heartbeat every 15s.

## One thing the AI got wrong that I fixed by hand
The AI pinned the mobile app to Expo SDK 51, which didn't match the version of Expo Go on my phone, so the app wouldn't open. I fixed it by creating a fresh Expo app with create-expo-app, copying App.tsx and api.ts into it, and replacing the old mobile folder. The app code itself worked unchanged.
