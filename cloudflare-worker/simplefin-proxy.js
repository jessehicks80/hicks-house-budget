/**
 * Cloudflare Worker: SimpleFIN Bridge Relay for Hicks Household Financial Command Center
 *
 * Environment Variables (set in Cloudflare Worker -> Settings -> Variables & Secrets):
 *   SIMPLEFIN_ACCESS_URL : Your claimed SimpleFIN Access URL (https://user:pass@beta-bridge.simplefin.org/simplefin)
 */

const FIREBASE_PROJECT_ID = "hicks-house-budget";
const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const ALLOWED_EMAILS = new Set([
  "jessehicks80@gmail.com",
  "lauriejennifer2@gmail.com"
]);

const ALLOWED_ORIGINS = new Set([
  "https://jessehicks80.github.io"
]);

function corsHeaders(origin) {
  const allowOrigin =
    ALLOWED_ORIGINS.has(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin || "")
      ? origin
      : "https://jessehicks80.github.io";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400"
  };
}

function base64UrlToUint8Array(b64url) {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64url.length / 4) * 4, "=");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeJwtPart(b64url) {
  const bytes = base64UrlToUint8Array(b64url);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function verifyFirebaseIdToken(idToken) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) return { ok: false, reason: "Malformed Firebase ID token." };

  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtPart(headerB64);
  const payload = decodeJwtPart(payloadB64);

  if (header.alg !== "RS256" || !header.kid) {
    return { ok: false, reason: "Unsupported token algorithm." };
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    return { ok: false, reason: "Token audience mismatch." };
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    return { ok: false, reason: "Token issuer mismatch." };
  }
  if (!payload.sub || typeof payload.exp !== "number" || payload.exp <= now) {
    return { ok: false, reason: "Firebase session expired — please refresh and try again." };
  }

  const jwksRes = await fetch(FIREBASE_JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!jwksRes.ok) {
    return { ok: false, reason: "Could not fetch Google public signing keys." };
  }
  const jwks = await jwksRes.json();
  const jwk = (jwks.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) {
    return { ok: false, reason: "Signing key not found." };
  }

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlToUint8Array(sigB64);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signingInput);
  if (!valid) {
    return { ok: false, reason: "Invalid token signature." };
  }

  const email = String(payload.email || "").trim().toLowerCase();
  if (!email || !ALLOWED_EMAILS.has(email)) {
    return { ok: false, reason: `Email "${email || "unknown"}" is not on the household allowlist.` };
  }

  return { ok: true, email };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = { ...corsHeaders(origin), "Content-Type": "application/json" };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    if (!env.SIMPLEFIN_ACCESS_URL) {
      return new Response(
        JSON.stringify({ error: "Worker missing SIMPLEFIN_ACCESS_URL secret." }),
        { status: 500, headers }
      );
    }

    const authHeader = request.headers.get("Authorization") || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!idToken) {
      return new Response(JSON.stringify({ error: "Missing Firebase Auth Bearer token." }), { status: 401, headers });
    }

    const authCheck = await verifyFirebaseIdToken(idToken);
    if (!authCheck.ok) {
      return new Response(JSON.stringify({ error: authCheck.reason }), { status: 403, headers });
    }

    try {
      const url = new URL(request.url);
      const daysBack = Math.min(60, Math.max(1, Number(url.searchParams.get("days") || 14)));
      const startDate = Math.floor((Date.now() - daysBack * 86400 * 1000) / 1000);

      const sfUrl = new URL(`${env.SIMPLEFIN_ACCESS_URL.replace(/\/+$/, "")}/accounts`);
      sfUrl.searchParams.set("start-date", String(startDate));
      sfUrl.searchParams.set("pending", "1");

      const username = decodeURIComponent(sfUrl.username);
      const password = decodeURIComponent(sfUrl.password);
      sfUrl.username = "";
      sfUrl.password = "";

      const sfRes = await fetch(sfUrl.toString(), {
        headers: {
          Authorization: `Basic ${btoa(`${username}:${password}`)}`
        }
      });

      if (!sfRes.ok) {
        const errText = await sfRes.text();
        return new Response(
          JSON.stringify({ error: `SimpleFIN upstream error (${sfRes.status}): ${errText.slice(0, 200)}` }),
          { status: 502, headers }
        );
      }

      const payload = await sfRes.json();
      return new Response(JSON.stringify(payload), { status: 200, headers });
    } catch (err) {
      return new Response(JSON.stringify({ error: err?.message || "SimpleFIN relay failure" }), {
        status: 500,
        headers
      });
    }
  }
};
