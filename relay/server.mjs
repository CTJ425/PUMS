/**
 * Lightweight zero-dependency Egress Relay for Cloudflare Tunnel.
 *
 * Keeps Cloudflare Pages + KV + Supabase untouched while routing upstream fetches
 * through a clean residential/dedicated IP with global Single-Flight coalescing,
 * pacing queue, short-lived LRU cache, and 429 circuit breaking.
 *
 * Run:
 *   RELAY_SECRET="your-strong-secret" node relay/server.mjs
 */

import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT || 8799);
const HOST = process.env.HOST || "127.0.0.1";
const UPSTREAM_BASE = (process.env.UPSTREAM_BASE || "https://rebirth-maple.com").replace(/\/+$/, "");
const RELAY_SECRET = (process.env.RELAY_SECRET || "").trim();
const MIN_GAP_MS = Math.max(0, Number(process.env.RELAY_MIN_GAP_MS || 250));
const MAX_CONCURRENCY = Math.max(1, Number(process.env.RELAY_MAX_CONCURRENCY || 2));
const CACHE_TTL_MS = Math.max(0, Number(process.env.RELAY_CACHE_TTL_MS || 15_000));
const CACHE_MAX_ENTRIES = Math.max(50, Number(process.env.RELAY_CACHE_MAX_ENTRIES || 500));
const COOLDOWN_MS = Math.max(1000, Number(process.env.RELAY_COOLDOWN_MS || 15_000));
const TIMEOUT_MS = Math.max(1000, Number(process.env.RELAY_TIMEOUT_MS || 11_000));

const ALLOWED_PREFIXES = [
  "/api/marketplace/",
  "/gameinfo/",
  "/assets/",
  "/images/items/",
  "/zh-tw/market",
];

if (!RELAY_SECRET) {
  console.error("[relay] FATAL: RELAY_SECRET environment variable is required.");
  process.exit(1);
}

const secretDigest = crypto.createHash("sha256").update(RELAY_SECRET).digest();

function verifySecret(supplied) {
  if (!supplied) return false;
  const suppliedDigest = crypto.createHash("sha256").update(supplied.trim()).digest();
  return crypto.timingSafeEqual(secretDigest, suppliedDigest);
}

function isAllowedPath(pathname) {
  return ALLOWED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

// ---------------------------------------------------------------------------
// Global state: LRU cache, Single-Flight map, Pacing queue & Circuit Breaker
// ---------------------------------------------------------------------------
/** @type {Map<string, { status: number, contentType: string, body: Buffer, expiresAt: number }>} */
const responseCache = new Map();
/** @type {Map<string, Promise<{ status: number, contentType: string, body: Buffer }>>} */
const inFlight = new Map();

let circuitOpenUntil = 0;
let activeCount = 0;
let lastDispatchAt = 0;
/** @type {Array<() => void>} */
const waitQueue = [];

function getCached(key) {
  const hit = responseCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  responseCache.delete(key);
  responseCache.set(key, hit);
  return hit;
}

function setCached(key, entry) {
  if (CACHE_TTL_MS <= 0) return;
  responseCache.delete(key);
  responseCache.set(key, { ...entry, expiresAt: Date.now() + CACHE_TTL_MS });
  if (responseCache.size > CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest) responseCache.delete(oldest);
  }
}

function acquireSlot() {
  return new Promise((resolve) => {
    const tryRun = () => {
      if (activeCount >= MAX_CONCURRENCY) {
        waitQueue.push(tryRun);
        return;
      }
      const now = Date.now();
      const waitMs = Math.max(0, lastDispatchAt + MIN_GAP_MS - now);
      if (waitMs > 0) {
        setTimeout(() => {
          if (activeCount >= MAX_CONCURRENCY) {
            waitQueue.push(tryRun);
          } else {
            activeCount += 1;
            lastDispatchAt = Date.now();
            resolve();
          }
        }, waitMs);
        return;
      }
      activeCount += 1;
      lastDispatchAt = now;
      resolve();
    };
    tryRun();
  });
}

function releaseSlot() {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

async function fetchUpstream(pathAndQuery) {
  if (Date.now() < circuitOpenUntil) {
    return {
      status: 429,
      contentType: "application/json; charset=utf-8",
      body: Buffer.from(JSON.stringify({ error: "Relay circuit breaker open" })),
    };
  }

  await acquireSlot();
  try {
    const targetUrl = `${UPSTREAM_BASE}${pathAndQuery}`;
    const res = await fetch(targetUrl, {
      method: "GET",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: "application/json, text/html, image/*;q=0.8",
        "User-Agent": "PUMS-Market-Relay/1.0",
      },
    });
    const arrayBuf = await res.arrayBuffer();
    const body = Buffer.from(arrayBuf);
    const contentType = res.headers.get("content-type") || "application/octet-stream";

    if (res.status === 429 || res.status === 403) {
      circuitOpenUntil = Date.now() + COOLDOWN_MS;
    } else if (res.ok) {
      setCached(pathAndQuery, { status: res.status, contentType, body });
    }

    return { status: res.status, contentType, body };
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      status: timedOut ? 504 : 502,
      contentType: "application/json; charset=utf-8",
      relayError: timedOut ? "upstream-timeout" : "upstream-error",
      body: Buffer.from(
        JSON.stringify({ error: err instanceof Error ? err.message : "Upstream fetch failed" }),
      ),
    };
  } finally {
    releaseSlot();
  }
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (reqUrl.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        ok: true,
        cacheSize: responseCache.size,
        inFlight: inFlight.size,
        activeCount,
        queued: waitQueue.length,
        circuitOpen: Date.now() < circuitOpenUntil,
      }),
    );
    return;
  }

  if (req.method !== "GET") {
    res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  if (!verifySecret(String(req.headers["x-relay-secret"] || ""))) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Forbidden" }));
    return;
  }

  if (!isAllowedPath(reqUrl.pathname)) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Path not allowed" }));
    return;
  }

  const pathAndQuery = `${reqUrl.pathname}${reqUrl.search}`;
  const cached = getCached(pathAndQuery);
  if (cached) {
    res.writeHead(cached.status, {
      "Content-Type": cached.contentType,
      "X-Relay-Cache": "HIT",
    });
    res.end(cached.body);
    return;
  }

  let promise = inFlight.get(pathAndQuery);
  const coalesced = Boolean(promise);
  if (!promise) {
    promise = fetchUpstream(pathAndQuery).finally(() => {
      inFlight.delete(pathAndQuery);
    });
    inFlight.set(pathAndQuery, promise);
  }

  const result = await promise;
  const outHeaders = {
    "Content-Type": result.contentType,
    "X-Relay-Cache": coalesced ? "COALESCED" : "MISS",
  };
  if (result.relayError) {
    outHeaders["X-Relay-Error"] = result.relayError;
  }
  res.writeHead(result.status, outHeaders);
  res.end(result.body);
});

server.listen(PORT, HOST, () => {
  console.log(`[relay] Listening on http://${HOST}:${PORT} -> ${UPSTREAM_BASE}`);
});
