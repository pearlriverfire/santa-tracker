# Pearl River Santa Tracker — Cloudflare live relay (test only)

This folder contains an isolated Cloudflare Worker + SQLite-backed Durable Object prototype for distributing live GPS updates to public viewers over WebSockets.

**This is a test branch. It does not change the production GitHub Pages tracker, Firebase listeners, transmitter, admin console, or public URL.**

Cloudflare Git integration is configured to deploy this folder from the `cloudflare-live-relay-test` branch.

## Endpoints

- `GET /health` — basic deployment check.
- `GET /ws` — receive-only WebSocket for approved Pearl River Fire origins.
- `POST /publish` — authenticated transmitter endpoint. Requires `Authorization: Bearer <PUBLISH_TOKEN>` and a JSON location object.

The relay forwards the JSON object unchanged inside a message shaped like:
```json
{ "type": "location", "receivedAt": 0, "data": { } }
```

A newly connected viewer receives the most recently published message, if one exists.

## Deploy to Cloudflare Workers Free

1. Create a separate Worker named `pearl-river-santa-live-relay`. Do not modify the existing `santa-tracker-auth` Worker.
2. Deploy the contents of this folder using Wrangler, or create the Worker in the dashboard and use this folder's `worker.js` and `wrangler.toml` as the source/configuration.
3. Add a Worker **Secret** named `PUBLISH_TOKEN`. Generate a long random value and keep it private. Never put it in this repository or public browser code.
4. Confirm `GET https://<worker-host>/health` returns `{"ok":true,...}`.
5. Confirm `/ws` accepts WebSocket connections from the public tracker origin.

## Safe test sequence

1. First deploy and test the relay without changing the live website.
2. Next, add a separate opt-in publisher to the GPS transmitter. It will continue writing to Firebase exactly as it does now and additionally send the same GPS sample to this relay.
3. Add a hidden/test-only viewer page that reads the relay and compare coordinates/timestamps with Firebase.
4. Load-test 500–1,000 simulated viewers and verify update latency, reconnect behavior, CPU/daily request usage, and Cloudflare limits.
5. Only after those tests pass should a separate opt-in change be considered for the production public page. Keep the Firebase read path available as a one-switch fallback.

## Important free-tier capacity note

Cloudflare's current Durable Objects Free allowance includes 100,000 requests/day and 13,000 GB-seconds/day. The initial WebSocket connection and publisher HTTP requests consume request allowance; outgoing WebSocket broadcasts are not billed as individual requests. A one-second publisher interval would create about 86,400 publish requests/day before reconnects and other traffic, so start testing at 2 seconds and monitor the dashboard. This is a capacity experiment, not a guarantee that 1,000 viewers will remain within every free allowance.

## Rollback

No production files are changed by this prototype. To abandon it, simply leave this branch unmerged and do not change the transmitter or public page. If a future production switch is made, it must retain the Firebase listener behind a reversible fallback setting.
