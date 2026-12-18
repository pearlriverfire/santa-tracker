const ALLOWED_ORIGINS = new Set([
  "https://www.pearlriverfire.org",
  "https://pearlriverfire.org",
  "https://pearlriverfire.github.io"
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

    if (url.pathname === "/publish" && request.method === "POST") {
      if (!env.PUBLISH_TOKEN) return json({ error: "Publisher is not configured" }, 503, origin);
      const supplied = request.headers.get("Authorization") || "";
      if (supplied !== "Bearer " + env.PUBLISH_TOKEN) return json({ error: "Unauthorized" }, 401, origin);

      const raw = await request.text();
      if (!raw || raw.length > 8192) return json({ error: "Invalid payload size" }, 413, origin);
      let payload;
      try { payload = JSON.parse(raw); }
      catch { return json({ error: "Invalid JSON" }, 400, origin); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return json({ error: "Expected a location object" }, 400, origin);
      }

      const id = env.SANTA_LIVE_ROOM.idFromName("public-live-santa");
      const internal = new Request("https://santa-live-room/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: raw
      });
      const result = await env.SANTA_LIVE_ROOM.get(id).fetch(internal);
      if (!result.ok) return json({ error: "Relay rejected location" }, 502, origin);
      return json({ ok: true }, 200, origin);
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
      const raw = await request.text();
      if (!raw || raw.length > 8192) return new Response("Invalid payload", { status: 413 });
      let payload;
      try { payload = JSON.parse(raw); }
      catch { return new Response("Invalid JSON", { status: 400 }); }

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
