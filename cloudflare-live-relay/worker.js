const ALLOWED_ORIGINS = new Set([
  "https://www.pearlriverfire.org",
  "https://pearlriverfire.org",
  "https://pearlriverfire.github.io",
  "https://pearl-river-santa-live-relay.mitchellgeissler.workers.dev"
]);

// These are the same transmitter UIDs already authorized by the Santa Tracker.
const ALLOWED_PUBLISHER_UIDS = new Set([
  "lJ7TrZpzC1Mh33jGtoq0lfDlMsr2",
  "Gk7Daes314crTYlF2ZUgixd3Aww1"
]);

function json(data, status = 200, origin = "") {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function verifyFirebaseIdToken(idToken, apiKey) {
  // Firebase Identity Toolkit validates signature, issuer, audience, expiry,
  // and revocation/validity of the supplied Firebase ID token.
  const response = await fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(apiKey),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );
  if (!response.ok) return null;
  const result = await response.json();
  const user = result && Array.isArray(result.users) ? result.users[0] : null;
  if (!user || !user.localId || !ALLOWED_PUBLISHER_UIDS.has(user.localId)) return null;
  return user.localId;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "600",
          "Vary": "Origin"
        }
      });
    }

    if ((url.pathname === "/phone-test" || url.pathname === "/phone-relay-test") && request.method === "GET") {
      return env.ASSETS.fetch(new Request(new URL("/phone-relay-test.html", request.url)));
    }

    if ((url.pathname === "/viewer-test" || url.pathname === "/viewer-test.html") && request.method === "GET") {
      return env.ASSETS.fetch(new Request(new URL("/viewer-test.html", request.url)));
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "pearl-river-santa-live-relay", mode: "test" }, 200, origin);
    }

    if (url.pathname === "/ws" && request.method === "GET") {
      if (!ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed" }, 403);
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "WebSocket upgrade required" }, 426, origin);
      }
      const id = env.SANTA_LIVE_ROOM.idFromName("public-live-santa");
      return env.SANTA_LIVE_ROOM.get(id).fetch(request);
    }

    if ((url.pathname === "/publish" || url.pathname === "/offline" || url.pathname === "/start") && request.method === "POST") {
      // Browser callers must come from the official tracker origins. Native
      // callers may omit Origin; in both cases Firebase authentication is required.
      if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed" }, 403);
      if (!env.FIREBASE_WEB_API_KEY) return json({ error: "Firebase verification is not configured" }, 503, origin);

      const authorization = request.headers.get("Authorization") || "";
      const match = authorization.match(/^Bearer\s+(.+)$/i);
      if (!match) return json({ error: "Firebase bearer token required" }, 401, origin);
      const uid = await verifyFirebaseIdToken(match[1], env.FIREBASE_WEB_API_KEY);
      if (!uid) return json({ error: "Unauthorized Firebase account" }, 401, origin);

      const isOffline = url.pathname === "/offline";
      const isStart = url.pathname === "/start";
      let payload = { status: "stopped", updatedAt: Date.now() };
      if (!isOffline && !isStart) {
        const raw = await request.text();
        if (!raw || raw.length > 8192) return json({ error: "Invalid payload size" }, 413, origin);
        try { payload = JSON.parse(raw); }
        catch { return json({ error: "Invalid JSON" }, 400, origin); }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          return json({ error: "Expected a location object" }, 400, origin);
        }
        const lat = Number(payload.lat), lng = Number(payload.lng);
        const updatedAt = Number(payload.updatedAt);
        if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
            !Number.isFinite(lng) || lng < -180 || lng > 180 ||
            !Number.isFinite(updatedAt) || updatedAt <= 0) {
          return json({ error: "Invalid GPS location fields" }, 400, origin);
        }
      }

      const id = env.SANTA_LIVE_ROOM.idFromName("public-live-santa");
      const internalPath = isOffline ? "/offline" : isStart ? "/start" : "/publish";
      const internal = new Request("https://santa-live-room" + internalPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, publisherUid: uid })
      });
      const result = await env.SANTA_LIVE_ROOM.get(id).fetch(internal);
      if (!result.ok) return json({ error: "Relay rejected " + (isOffline ? "offline state" : "location") }, 502, origin);
      const resultBody = await result.json();
      return json({ ok: true, delivered: resultBody.delivered ?? 0, status: isOffline ? "offline" : isStart ? "started" : "live" }, 200, origin);
    }

    return json({ error: "Not found" }, 404, origin);
  }
};

export class SantaLiveRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/publish" && request.method === "POST") {
      // Once OFFLINE is received, reject every queued/in-flight GPS publish until
      // the transmitter explicitly sends START again.
      const stopped = await this.state.storage.get("stopped");
      if (stopped === true) return Response.json({ ok: false, error: "Transmitter is stopped" }, { status: 409 });
      const raw = await request.text();
      if (!raw || raw.length > 8192) return new Response("Invalid payload", { status: 413 });
      let payload;
      try { payload = JSON.parse(raw); }
      catch { return new Response("Invalid JSON", { status: 400 }); }

      // Recheck immediately before committing/broadcasting. The first check
      // happens before the request body is read; OFFLINE may arrive while that
      // asynchronous read is in progress.
      const stoppedBeforeBroadcast = await this.state.storage.get("stopped");
      if (stoppedBeforeBroadcast === true) {
        return Response.json({ ok: false, error: "Transmitter stopped before GPS publish completed" }, { status: 409 });
      }
      const message = JSON.stringify({
        type: "location",
        receivedAt: Date.now(),
        data: payload
      });
      await this.state.storage.put("latest", message);

      let delivered = 0;
      for (const socket of this.state.getWebSockets()) {
        try { socket.send(message); delivered++; }
        catch { try { socket.close(1011, "Delivery failed"); } catch {} }
      }
      return Response.json({ ok: true, delivered });
    }

    if (url.pathname === "/start" && request.method === "POST") {
      await this.state.storage.put("stopped", false);
      return Response.json({ ok: true, status: "started" });
    }

    if (url.pathname === "/offline" && request.method === "POST") {
      await this.state.storage.put("stopped", true);
      const payload = { status: "stopped", updatedAt: Date.now() };
      const message = JSON.stringify({ type: "offline", receivedAt: Date.now(), data: payload });
      await this.state.storage.put("latest", message);
      let delivered = 0;
      for (const socket of this.state.getWebSockets()) {
        try { socket.send(message); delivered++; }
        catch { try { socket.close(1011, "Delivery failed"); } catch {} }
      }
      return Response.json({ ok: true, delivered, status: "offline" });
    }

    if (url.pathname === "/ws" && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);

      const latest = await this.state.storage.get("latest");
      if (latest) {
        try { server.send(latest); } catch {}
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  webSocketMessage() {
    // Public clients are receive-only; no client messages are needed.
  }

  webSocketClose(socket) {
    try { socket.close(); } catch {}
  }

  webSocketError(socket) {
    try { socket.close(1011, "WebSocket error"); } catch {}
  }
}
