const ALLOWED_ORIGINS = new Set([
  "https://www.pearlriverfire.org",
  "https://pearlriverfire.org",
  "https://mookiemoo1103.github.io",
  "https://pearl-river-santa-live-relay.mitchellgeissler.workers.dev"
]);

const FIREBASE_UID = "lJ7TrZpzC1Mh33jGtoq0lfDlMsr2";

function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function jsonResponse(data, status, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function pemToArrayBuffer(pem) {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "").replace(/\s/g, "");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function makeFirebaseCustomToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(new TextEncoder().encode(JSON.stringify({
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now,
    exp: now + 300,
    uid: FIREBASE_UID
  })));
  const unsigned = header + "." + claims;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned)
  );
  return unsigned + "." + b64url(new Uint8Array(signature));
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "600",
          "Vary": "Origin"
        }
      });
    }

    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/login") {
      return jsonResponse({ error: "Not found" }, 404, origin);
    }
    if (!ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Forbidden" }, 403, "");
    }
    if (!env.SANTA_PASSWORD || !env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      return jsonResponse({ error: "Authentication service is not configured" }, 503, origin);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid request" }, 400, origin);
    }
    if (!body || typeof body.password !== "string" || body.password.length > 256) {
      return jsonResponse({ error: "Invalid password" }, 401, origin);
    }

    const suppliedHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.password)));
    const expectedHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.SANTA_PASSWORD)));
    let difference = suppliedHash.length ^ expectedHash.length;
    for (let i = 0; i < suppliedHash.length; i++) difference |= suppliedHash[i] ^ expectedHash[i];
    if (difference !== 0) return jsonResponse({ error: "Incorrect password" }, 401, origin);

    try {
      const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (serviceAccount.project_id !== "santa-tracker-c6acf" ||
          !serviceAccount.client_email || !serviceAccount.private_key) {
        throw new Error("Invalid service account configuration");
      }
      const customToken = await makeFirebaseCustomToken(serviceAccount);
      return jsonResponse({ token: customToken }, 200, origin);
    } catch {
      return jsonResponse({ error: "Could not create secure Firebase session" }, 500, origin);
    }
  }
};
