/**
 * Cloudflare Worker: SimpleFIN Bridge Relay for Hicks Household Financial Command Center
 *
 * Environment Variables (set in Cloudflare Worker -> Settings -> Variables & Secrets):
 *   SIMPLEFIN_ACCESS_URL : Your claimed SimpleFIN Access URL (https://user:pass@beta-bridge.simplefin.org/simplefin)
 *   FIREBASE_API_KEY     : Your Firebase Web API Key (from firebase-config.js)
 */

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

async function verifyFirebaseUser(idToken, apiKey) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );
  if (!res.ok) return null;
  const data = await res.json();
  const email = String(data?.users?.[0]?.email || "").trim().toLowerCase();
  return ALLOWED_EMAILS.has(email) ? email : null;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = { ...corsHeaders(origin), "Content-Type": "application/json" };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    if (!env.SIMPLEFIN_ACCESS_URL || !env.FIREBASE_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Worker missing SIMPLEFIN_ACCESS_URL or FIREBASE_API_KEY secret." }),
        { status: 500, headers }
      );
    }

    const authHeader = request.headers.get("Authorization") || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!idToken) {
      return new Response(JSON.stringify({ error: "Missing Firebase Auth Bearer token." }), { status: 401, headers });
    }

    const email = await verifyFirebaseUser(idToken, env.FIREBASE_API_KEY);
    if (!email) {
      return new Response(JSON.stringify({ error: "Unauthorized household user." }), { status: 403, headers });
    }

    try {
      const url = new URL(request.url);
      const daysBack = Math.min(60, Math.max(1, Number(url.searchParams.get("days") || 14)));
      const startDate = Math.floor((Date.now() - daysBack * 86400 * 1000) / 1000);

      const sfUrl = new URL(`${env.SIMPLEFIN_ACCESS_URL.replace(/\/+$/, "")}/accounts`);
      sfUrl.searchParams.set("start-date", String(startDate));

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
