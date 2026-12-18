# Pearl River Santa Tracker — Cloudflare live relay (test only)

This folder contains an isolated Cloudflare Worker + SQLite-backed Durable Object prototype for distributing live GPS updates to public viewers over WebSockets.

**This is a test branch. It does not change the production GitHub Pages tracker, Firebase listeners, transmitter, admin console, or public URL.**

Cloudflare Git integration is configured to deploy this folder from the `cloudflare-live-relay-test` branch.

## Endpoints

- `GET /health` — basic deployment check.
- `GET /ws` — receive-only WebSocket for approved Pearl River Fire origins.
- `POST /publish` — authenticated transmitter endpoint. Requires `Authorization: Bearer <Firebase ID token>` and a JSON GPS location object.
- `POST /offline` — authenticated transmitter endpoint. Requires the same Bearer token and immediately broadcasts and persists the stopped state.

The relay verifies the Firebase ID token with Firebase Identity Toolkit and permits only the two existing authorized transmitter UIDs. No permanent publisher secret is embedded in browser code.

The relay forwards the location inside a message shaped like:
```json
{ "type": "location", "receivedAt": 0, "data": { } }
```

A newly connected viewer receives the most recently published message, if one exists. When tracking stops, `/offline` replaces the stored message with an explicit offline state and immediately broadcasts it to connected viewers.

## Cloudflare configuration

Add a Worker **secret or environment variable** named `FIREBASE_WEB_API_KEY` containing the Firebase web API key for project `santa-tracker-c6acf`. This is the same public project API key already used by the website's Firebase client configuration; it is used here to call the Firebase token-verification endpoint. Do not add a Firebase service-account private key or a permanent publisher token.

After the Worker redeploys, confirm `GET https://<worker-host>/health` returns `{"ok":true,...}` and `/ws` accepts WebSocket connections from the public tracker origin.

## Safe test sequence

1. Deploy and test the relay without changing the live website.
2. Test the transmitter's authenticated `/publish` and `/offline` calls. It must obtain a fresh Firebase ID token with `auth.currentUser.getIdToken()`, send it as a Bearer token, and continue writing GPS data to Firebase exactly as it does now.
3. Test with a controlled GPS sample and a hidden/test-only viewer page; compare coordinates and timestamps with Firebase.
4. Load-test simulated viewers and verify update latency, reconnect behavior, CPU/daily request usage, and Cloudflare limits.
5. Only after those tests pass should a separate opt-in change be considered for the production public page. Keep the Firebase read path available as a one-switch fallback.

**Prototype limitation:** this first implementation calls Firebase Identity Toolkit to validate each publish token. That adds an outbound verification request per GPS publish, so it is suitable for controlled testing, not yet optimized for high-frequency production publishing. Before a large live rollout, replace per-update validation with a secure, cached cryptographic Firebase ID-token verifier and load-test it.

## Important free-tier capacity note

Cloudflare Durable Objects usage and plan limits must be checked in the account dashboard before a large test. A capacity experiment is not a guarantee that 1,000 viewers will remain within every free allowance.

## Rollback

No production files are changed by this prototype. To abandon it, simply leave this branch unmerged and do not change the transmitter or public page. If a future production switch is made, it must retain the Firebase listener behind a reversible fallback setting.


## Controlled WebSocket viewer load test

The optional k6 script at `load-test/relay-viewers.js` opens receive-only viewer connections. It does not publish GPS data or write to Firebase.

Install k6, then run staged tests from a terminal:

```bash
VUS=10 DURATION=1m HOLD_SECONDS=60 k6 run load-test/relay-viewers.js
VUS=25 DURATION=2m HOLD_SECONDS=120 k6 run load-test/relay-viewers.js
VUS=50 DURATION=2m HOLD_SECONDS=120 k6 run load-test/relay-viewers.js
VUS=100 DURATION=2m HOLD_SECONDS=120 k6 run load-test/relay-viewers.js
```

Only increase the stage after reviewing the prior run's connection failures, received-message count, latency, Worker errors, and account usage. Do not jump directly to 500 or 1,000. Stop immediately if errors rise, the Worker approaches plan limits, or the test affects normal tracker use. Run the higher stages only with permission and when the test will not disrupt public service.

The script measures viewer connection success and message arrival latency when location messages are being published. Keep the isolated test transmitter active during the test if you want to measure message delivery; otherwise the script still measures connection capacity but has no live messages to time. A k6 test is a controlled synthetic load test, not proof of real-world capacity from all devices and networks.
