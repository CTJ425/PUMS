import { normalizeExtra } from "../../../shared/extraKeys.ts";
import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import { computePeriodAvgMedian } from "../../../shared/marketMath.ts";
import type { TimeseriesResponse, UpstreamEnvelope } from "../../../shared/types.ts";
import { emitLog } from "./logger.ts";
import { buildIconMapPayloadFromRaw, ICON_MAP_KV_KEY } from "./itemIcons.ts";
import { upsertBenchmarkCacheBatch } from "./supabaseCache.ts";

export interface PagesEnv {
  MARKET_CACHE?: KVNamespace;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  GAMEINFO_ITEMS_PATH?: string;
  /** Optional Cloudflare Tunnel Egress Relay URL (e.g. https://relay.yourdomain.com) */
  UPSTREAM_RELAY_URL?: string;
  /** Shared secret sent as X-Relay-Secret to the Egress Relay */
  UPSTREAM_RELAY_SECRET?: string;
  /** Discord Application Public Key (hex) for Ed25519 HTTP Interactions verification */
  DISCORD_PUBLIC_KEY?: string;
  /** Optional public app URL override for Discord links & signed card URLs */
  PUBLIC_APP_URL?: string;
}

export const UPSTREAM_BASE = "https://rebirth-maple.com";

interface RouteRule {
  upstreamPath: string;
  ttlSeconds: number;
  staleSeconds: number;
  maxSize: number;
  allowedParams: ReadonlySet<string>;
  useKv?: boolean;
}

const MARKET_ROUTES: Record<string, RouteRule> = {
  status: {
    upstreamPath: "/api/marketplace/status",
    ttlSeconds: 30,
    staleSeconds: 300,
    maxSize: 50,
    allowedParams: new Set(),
  },
  categories: {
    upstreamPath: "/api/marketplace/categories",
    ttlSeconds: 3600,
    staleSeconds: 86400,
    maxSize: 50,
    allowedParams: new Set(),
    useKv: true,
  },
  "items/grouped": {
    upstreamPath: "/api/marketplace/items/grouped",
    ttlSeconds: 45,
    staleSeconds: 3600,
    maxSize: 50,
    allowedParams: new Set([
      "itemCategory",
      "itemMainType",
      "itemSubType",
      "itemName",
      "cursor",
      "size",
      "level",
      "job",
      "gender",
      "option",
      "sort",
    ]),
  },
  "items/grouped/options": {
    upstreamPath: "/api/marketplace/items/grouped/options",
    ttlSeconds: 45,
    staleSeconds: 3600,
    maxSize: 100,
    allowedParams: new Set([
      "itemCode",
      "itemMainType",
      "itemSubType",
      "cursor",
      "size",
      "option",
      "sort",
    ]),
  },
  "items/itemOption": {
    upstreamPath: "/api/marketplace/items/itemOption",
    ttlSeconds: 25,
    staleSeconds: 300,
    maxSize: 50,
    allowedParams: new Set([
      "itemCode",
      "itemMainType",
      "itemSubType",
      "itemName",
      "status",
      "sort",
      "cursor",
      "size",
    ]),
  },
  "items/stats/timeseries": {
    upstreamPath: "/api/marketplace/items/stats/timeseries",
    ttlSeconds: 1800,
    staleSeconds: 86400,
    maxSize: 50,
    allowedParams: new Set([
      "itemCode",
      "itemMainType",
      "itemSubType",
      "days",
    ]),
  },
};

const EXTRA_PARAM_RE = /^extra\[[a-z0-9_]{1,8}\]$/i;

export function jsonResponse(
  body: unknown,
  status = 200,
  cacheSeconds = 0,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  };
  if (cacheSeconds > 0) {
    headers["Cache-Control"] = `public, max-age=${cacheSeconds}`;
  } else {
    headers["Cache-Control"] = "no-store";
  }
  if (extraHeaders) {
    Object.assign(headers, extraHeaders);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

const MAX_PROXY_PARAM_LENGTH = 256;
const MAX_COMPLEX_EXTRA_LENGTH = 2048;
const ALLOWED_UPSTREAM_JOBS = new Set([
  "Warrior",
  "Magician",
  "Archer",
  "Thief",
  "Pirate",
  "Common",
  "Beginner",
]);

function buildCanonicalUpstreamUrl(
  route: RouteRule,
  incomingSearch: URLSearchParams,
): string {
  const clean = new URLSearchParams();
  const entries = [...incomingSearch.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [key, rawVal] of entries) {
    if (key.length > 32) continue;
    const limit =
      key === "extra[g2]" || key === "extra[m1]"
        ? MAX_COMPLEX_EXTRA_LENGTH
        : MAX_PROXY_PARAM_LENGTH;
    const val = rawVal.trim().slice(0, limit);
    if (!val) continue;
    const isExtra =
      (route.upstreamPath.endsWith("/itemOption") ||
        route.upstreamPath.endsWith("/timeseries")) &&
      EXTRA_PARAM_RE.test(key);
    if (!route.allowedParams.has(key) && !isExtra) continue;

    if (key === "size") {
      const n = Number(val);
      const clamped = Number.isFinite(n)
        ? Math.max(1, Math.min(route.maxSize, Math.trunc(n)))
        : 20;
      clean.set("size", String(clamped));
    } else if (key === "days") {
      const n = Number(val);
      const validDays = n === 30 || n === 90 ? n : 7;
      clean.set("days", String(validDays));
    } else if (key === "job") {
      if (ALLOWED_UPSTREAM_JOBS.has(val)) {
        clean.set("job", val);
      }
    } else {
      clean.set(key, val);
    }
  }
  const qs = clean.toString();
  return `${UPSTREAM_BASE}${route.upstreamPath}${qs ? `?${qs}` : ""}`;
}

export type CircuitScope = "interactive" | "background";

export interface UpstreamFetchOptions {
  timeoutMs?: number;
  retries?: number;
  env?: PagesEnv;
  signal?: AbortSignal;
  /** Bypass isolate-level single-flight deduplication (default: false) */
  skipSingleFlight?: boolean;
  /** Asymmetric circuit breaker bucket (default: "interactive") */
  circuitScope?: CircuitScope;
}

export type UpstreamFailureReason =
  | "timeout"
  | "circuit_open"
  | "rate_limited"
  | "waf_blocked"
  | "bad_request"
  | "upstream_error";

export interface UpstreamFetchResult {
  ok: boolean;
  status: number;
  text: string;
  parsed: UpstreamEnvelope<unknown> | null;
  circuitOpen?: boolean;
  viaRelay?: boolean;
  reason?: UpstreamFailureReason;
  retryAfterSeconds?: number;
}

const CIRCUIT_DEFAULT_429_MS = 10_000;
const CIRCUIT_DEFAULT_403_MS = 18_000;
const CIRCUIT_MIN_COOLDOWN_MS = 5_000;
const CIRCUIT_MAX_COOLDOWN_MS = 30_000;
const circuitOpenUntil: Record<CircuitScope, number> = {
  interactive: 0,
  background: 0,
};
const inFlightFetches = new Map<string, Promise<UpstreamFetchResult>>();
const revalidatingKeys = new Set<string>();

interface IsolateCacheEntry {
  text: string;
  fetchedAtMs: number;
  staleUntilMs: number;
}

const ISOLATE_CACHE_MAX_ENTRIES = 64;
const isolateStaleCache = new Map<string, IsolateCacheEntry>();

function getIsolateStaleEntry(key: string): IsolateCacheEntry | null {
  const entry = isolateStaleCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.staleUntilMs) {
    isolateStaleCache.delete(key);
    return null;
  }
  // Refresh LRU order
  isolateStaleCache.delete(key);
  isolateStaleCache.set(key, entry);
  return entry;
}

function putIsolateStaleEntry(
  key: string,
  text: string,
  fetchedAtMs: number,
  staleSeconds: number,
): void {
  if (!text || staleSeconds <= 0) return;
  isolateStaleCache.delete(key);
  isolateStaleCache.set(key, {
    text,
    fetchedAtMs,
    staleUntilMs: fetchedAtMs + staleSeconds * 1000,
  });
  if (isolateStaleCache.size > ISOLATE_CACHE_MAX_ENTRIES) {
    const oldest = isolateStaleCache.keys().next().value;
    if (oldest) isolateStaleCache.delete(oldest);
  }
}

export function parseRetryAfterMs(headerVal: string | null | undefined, nowMs = Date.now()): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;

  let ms: number | null = null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs > 0) {
      ms = Math.ceil(secs * 1000);
    }
  } else {
    const dateMs = Date.parse(trimmed);
    if (Number.isFinite(dateMs)) {
      const diff = dateMs - nowMs;
      if (diff > 0) ms = diff;
    }
  }

  if (ms == null) return null;
  return Math.max(CIRCUIT_MIN_COOLDOWN_MS, Math.min(CIRCUIT_MAX_COOLDOWN_MS, ms));
}

export function getUpstreamCircuitRetryAfterSeconds(scope: CircuitScope = "interactive"): number {
  const now = Date.now();
  const until =
    scope === "interactive"
      ? circuitOpenUntil.interactive
      : Math.max(circuitOpenUntil.background, circuitOpenUntil.interactive);
  if (until <= now) return 0;
  return Math.max(1, Math.ceil((until - now) / 1000));
}

/**
 * Asymmetric circuit breaker:
 * - "interactive" only checks its own cooldown (background 429 never locks out user search/spotlight).
 * - "background" yields whenever either background OR interactive is cooling down.
 */
export function isUpstreamCircuitOpen(scope: CircuitScope = "interactive"): boolean {
  const now = Date.now();
  if (scope === "interactive") {
    return now < circuitOpenUntil.interactive;
  }
  return now < circuitOpenUntil.background || now < circuitOpenUntil.interactive;
}

export function resetUpstreamCircuitBreaker(): void {
  circuitOpenUntil.interactive = 0;
  circuitOpenUntil.background = 0;
  inFlightFetches.clear();
  revalidatingKeys.clear();
  isolateStaleCache.clear();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function isRelayFallbackStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || status === 521 || status === 522 || status === 524 || status === 530;
}

function combineSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  return externalSignal.aborted ? externalSignal : timeoutSignal;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || err.name === "TimeoutError";
}

function resolveRelayUrl(url: string, env?: PagesEnv): string | null {
  const relayBase = env?.UPSTREAM_RELAY_URL?.trim().replace(/\/+$/, "");
  if (!relayBase || !url.startsWith(UPSTREAM_BASE)) return null;
  return `${relayBase}${url.slice(UPSTREAM_BASE.length)}`;
}

function classifyFailureReason(
  status: number,
  timedOut: boolean,
  circuitOpen?: boolean,
): UpstreamFailureReason {
  if (circuitOpen) return "circuit_open";
  if (timedOut || status === 504) return "timeout";
  if (status === 429) return "rate_limited";
  if (status === 403) return "waf_blocked";
  if (status >= 400 && status < 500) return "bad_request";
  return "upstream_error";
}

async function fetchSingleTarget(
  targetUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxRetries: number,
  externalSignal?: AbortSignal,
): Promise<{
  ok: boolean;
  status: number;
  text: string;
  parsed: UpstreamEnvelope<unknown> | null;
  networkOrTimeoutError: boolean;
  timedOut: boolean;
  relayUpstreamTimeout: boolean;
  retryAfterMs?: number;
}> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (externalSignal?.aborted) {
      return {
        ok: false,
        status: 499,
        text: "",
        parsed: null,
        networkOrTimeoutError: false,
        timedOut: false,
        relayUpstreamTimeout: false,
      };
    }
    if (attempt > 0) {
      await sleep(300 + Math.floor(Math.random() * 200));
    }

    let res: Response;
    let text = "";
    try {
      res = await fetch(targetUrl, {
        method: "GET",
        signal: combineSignal(timeoutMs, externalSignal),
        headers,
      });
      text = await res.text();
    } catch (err) {
      // Never retry timeouts or user aborts (prevents 20s timeout black holes)
      if (externalSignal?.aborted) {
        return {
          ok: false,
          status: 499,
          text: "",
          parsed: null,
          networkOrTimeoutError: false,
          timedOut: false,
          relayUpstreamTimeout: false,
        };
      }
      const timedOut = isAbortOrTimeoutError(err);
      if (timedOut || attempt >= maxRetries) {
        return {
          ok: false,
          status: timedOut ? 504 : 502,
          text: "",
          parsed: null,
          networkOrTimeoutError: true,
          timedOut,
          relayUpstreamTimeout: false,
        };
      }
      continue;
    }

    const relayErrHeader = res.headers.get("x-relay-error") ?? "";
    const relayUpstreamTimeout = relayErrHeader === "upstream-timeout";
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.toLowerCase().includes("application/json")) {
      if (attempt < maxRetries && isRetryableStatus(res.status) && !relayUpstreamTimeout) continue;
      const retryAfterMs =
        res.status === 429 ? (parseRetryAfterMs(res.headers.get("retry-after")) ?? undefined) : undefined;
      return {
        ok: false,
        status: relayUpstreamTimeout ? 504 : res.status,
        text,
        parsed: null,
        networkOrTimeoutError: false,
        timedOut: relayUpstreamTimeout || res.status === 504,
        relayUpstreamTimeout,
        retryAfterMs,
      };
    }

    try {
      const parsed = JSON.parse(text) as UpstreamEnvelope<unknown>;
      const valid = parsed != null && parsed.code === "SUCCESS";
      return {
        ok: valid,
        status: res.status,
        text,
        parsed,
        networkOrTimeoutError: false,
        timedOut: false,
        relayUpstreamTimeout: false,
      };
    } catch {
      if (attempt < maxRetries) continue;
      return {
        ok: false,
        status: 502,
        text,
        parsed: null,
        networkOrTimeoutError: false,
        timedOut: false,
        relayUpstreamTimeout: false,
      };
    }
  }

  return {
    ok: false,
    status: 502,
    text: "",
    parsed: null,
    networkOrTimeoutError: true,
    timedOut: false,
    relayUpstreamTimeout: false,
  };
}

function openCircuitBreaker(scope: CircuitScope, status: number, retryAfterMs?: number): number {
  const cooldownMs =
    status === 429
      ? (retryAfterMs ?? CIRCUIT_DEFAULT_429_MS)
      : CIRCUIT_DEFAULT_403_MS;
  circuitOpenUntil[scope] = Math.max(circuitOpenUntil[scope], Date.now() + cooldownMs);
  return Math.max(1, Math.ceil(cooldownMs / 1000));
}

function raceWithAbort(
  promise: Promise<UpstreamFetchResult>,
  signal?: AbortSignal,
): Promise<UpstreamFetchResult> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.resolve({ ok: false, status: 499, text: "", parsed: null });
  }
  return new Promise<UpstreamFetchResult>((resolve, reject) => {
    const onAbort = () => {
      resolve({ ok: false, status: 499, text: "", parsed: null });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (res) => {
        signal.removeEventListener("abort", onAbort);
        resolve(res);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function performUpstreamFetch(
  url: string,
  options?: UpstreamFetchOptions,
): Promise<UpstreamFetchResult> {
  if (options?.signal?.aborted) {
    return { ok: false, status: 499, text: "", parsed: null };
  }

  const scope: CircuitScope = options?.circuitScope ?? "interactive";
  if (isUpstreamCircuitOpen(scope)) {
    return {
      ok: false,
      status: 429,
      text: "",
      parsed: null,
      circuitOpen: true,
      reason: "circuit_open",
      retryAfterSeconds: getUpstreamCircuitRetryAfterSeconds(scope),
    };
  }

  const timeoutMs = options?.timeoutMs ?? 9000;
  const maxRetries = Math.max(0, options?.retries ?? 1);
  const baseHeaders: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "PUMS-Market-Companion/1.0",
  };

  // Prefer CF Tunnel Egress Relay when configured; automatically fall back to direct fetch if relay is unreachable
  const relayUrl = resolveRelayUrl(url, options?.env);
  if (relayUrl) {
    const relayHeaders = { ...baseHeaders };
    const relaySecret = options?.env?.UPSTREAM_RELAY_SECRET?.trim();
    if (relaySecret) {
      relayHeaders["X-Relay-Secret"] = relaySecret;
    }
    // Give Relay a slightly larger deadline than its own internal upstream timeout (11s) to avoid timeout inversion
    const relayTimeoutMs = Math.max(timeoutMs + 3000, 14_000);
    const relayRes = await fetchSingleTarget(
      relayUrl,
      relayHeaders,
      relayTimeoutMs,
      0,
      options?.signal,
    );
    if (relayRes.ok) {
      return { ok: true, status: relayRes.status, text: relayRes.text, parsed: relayRes.parsed, viaRelay: true };
    }
    if (relayRes.status === 429 || relayRes.status === 403) {
      const retryAfterSeconds = openCircuitBreaker(scope, relayRes.status, relayRes.retryAfterMs);
      return {
        ok: false,
        status: relayRes.status,
        text: relayRes.text,
        parsed: null,
        viaRelay: true,
        reason: classifyFailureReason(relayRes.status, false),
        retryAfterSeconds,
      };
    }
    // If Relay itself is healthy and reported upstream timeout, do NOT fall back to CF IP
    if (relayRes.relayUpstreamTimeout) {
      return {
        ok: false,
        status: 504,
        text: relayRes.text,
        parsed: null,
        viaRelay: true,
        reason: "timeout",
      };
    }
    // Only fall back to direct upstream when relay itself appears offline/unreachable
    if (!relayRes.networkOrTimeoutError && !isRelayFallbackStatus(relayRes.status)) {
      return {
        ok: false,
        status: relayRes.status,
        text: relayRes.text,
        parsed: null,
        viaRelay: true,
        reason: classifyFailureReason(relayRes.status, relayRes.timedOut),
      };
    }
    if (options?.signal?.aborted) {
      return { ok: false, status: 499, text: "", parsed: null, viaRelay: true };
    }
  }

  const directRes = await fetchSingleTarget(url, baseHeaders, timeoutMs, maxRetries, options?.signal);
  let retryAfterSeconds: number | undefined;
  if (directRes.status === 429 || directRes.status === 403) {
    retryAfterSeconds = openCircuitBreaker(scope, directRes.status, directRes.retryAfterMs);
  }
  return {
    ok: directRes.ok,
    status: directRes.status,
    text: directRes.text,
    parsed: directRes.parsed,
    viaRelay: false,
    reason: directRes.ok ? undefined : classifyFailureReason(directRes.status, directRes.timedOut),
    retryAfterSeconds,
  };
}

export async function fetchUpstreamJson(
  url: string,
  options?: UpstreamFetchOptions,
): Promise<UpstreamFetchResult> {
  if (options?.signal?.aborted) {
    return { ok: false, status: 499, text: "", parsed: null };
  }
  if (options?.skipSingleFlight) {
    return performUpstreamFetch(url, options);
  }

  const existing = inFlightFetches.get(url);
  if (existing) {
    return raceWithAbort(existing, options?.signal);
  }

  const scope: CircuitScope = options?.circuitScope ?? "interactive";
  if (isUpstreamCircuitOpen(scope)) {
    return {
      ok: false,
      status: 429,
      text: "",
      parsed: null,
      circuitOpen: true,
      reason: "circuit_open",
      retryAfterSeconds: getUpstreamCircuitRetryAfterSeconds(scope),
    };
  }

  // Run the shared upstream fetch without tying it to one caller's AbortSignal so one
  // client cancelling never aborts other coalesced callers; each caller races its own signal.
  const sharedOptions: UpstreamFetchOptions | undefined = options
    ? { ...options, signal: undefined }
    : undefined;
  const promise = performUpstreamFetch(url, sharedOptions).finally(() => {
    inFlightFetches.delete(url);
  });
  inFlightFetches.set(url, promise);
  return raceWithAbort(promise, options?.signal);
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

function buildEdgeCacheResponse(
  bodyText: string,
  route: RouteRule,
  fetchedAtMs: number,
  cacheTag: string,
): Response {
  return new Response(bodyText, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${route.staleSeconds}`,
      "X-Fetched-At": String(fetchedAtMs),
      "X-Proxy-Cache": cacheTag,
    },
  });
}

function maybeFeedBenchmarkCacheFromTimeseries(
  subPath: string,
  upstreamUrl: string,
  parsed: UpstreamEnvelope<unknown> | null,
  env: PagesEnv,
  ctx: WaitUntilContext,
): void {
  if (subPath !== "items/stats/timeseries" || !parsed || parsed.code !== "SUCCESS") return;
  const parsedUrl = new URL(upstreamUrl);
  if (parsedUrl.searchParams.get("days") !== "30") return;

  const itemMainType = parsedUrl.searchParams.get("itemMainType")?.trim() ?? "";
  const itemCode = parsedUrl.searchParams.get("itemCode")?.trim() ?? "";
  if (!itemMainType || !itemCode) return;

  const rawSub = parsedUrl.searchParams.get("itemSubType")?.trim() ?? "";
  const itemSubType = rawSub && rawSub !== "_" ? rawSub : null;

  const rawExtra: Record<string, string> = {};
  for (const [key, val] of parsedUrl.searchParams.entries()) {
    const match = /^extra\[([a-z0-9_]{1,8})\]$/i.exec(key);
    if (match) rawExtra[match[1]] = val;
  }
  const normalizedExtra = normalizeExtra(rawExtra);
  const canonicalKey = canonicalizeItemKey(itemMainType, itemSubType, itemCode, normalizedExtra);
  const ts = parsed.data as TimeseriesResponse | null;
  const summary = computePeriodAvgMedian(ts?.points);

  ctx.waitUntil(
    upsertBenchmarkCacheBatch(env, [
      {
        canonicalKey,
        entry: { avgPrice30d: summary.avgPrice, sampleDays: summary.sampleDays },
      },
    ]).catch(() => {}),
  );
}

export async function handleMarketProxy(
  subPath: string,
  request: Request,
  env: PagesEnv,
  ctx: WaitUntilContext,
): Promise<Response> {
  const startedAt = Date.now();
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  const route = MARKET_ROUTES[subPath];
  if (!route) {
    return jsonResponse({ error: "Unknown market endpoint" }, 404);
  }

  const routeName = `market/${subPath}`;
  const reqUrl = new URL(request.url);
  const upstreamUrl = buildCanonicalUpstreamUrl(route, reqUrl.searchParams);
  const canonicalSearch = new URL(upstreamUrl).search;
  const kvKey = `market:${upstreamUrl}`;

  // 1. Check same-origin Edge Cache FIRST (fastest, skips KV latency on warm hits)
  const cache = (caches as unknown as { default?: Cache }).default;
  const edgeCacheUrl = new URL(
    `/_edge-cache/market/${subPath}${canonicalSearch}`,
    reqUrl.origin,
  ).toString();
  const edgeCacheKey = new Request(edgeCacheUrl, { method: "GET" });

  if (cache) {
    const hit = await cache.match(edgeCacheKey).catch(() => undefined);
    if (hit) {
      const fetchedAtMs = Number(hit.headers.get("X-Fetched-At") ?? "0");
      const ageMs = Number.isFinite(fetchedAtMs) && fetchedAtMs > 0 ? Date.now() - fetchedAtMs : 0;
      const hitText = await hit.text();
      putIsolateStaleEntry(
        edgeCacheUrl,
        hitText,
        Number.isFinite(fetchedAtMs) && fetchedAtMs > 0 ? fetchedAtMs : Date.now(),
        route.staleSeconds,
      );

      if (ageMs < route.ttlSeconds * 1000) {
        emitLog("info", {
          event: "api_proxy",
          route: routeName,
          cache: "EDGE-HIT",
          status: 200,
          ms: Date.now() - startedAt,
        });
        return new Response(hitText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=${Math.max(1, Math.floor((route.ttlSeconds * 1000 - ageMs) / 1000))}`,
            "X-Proxy-Cache": "EDGE-HIT",
          },
        });
      }

      // Stale hit: serve immediately and revalidate in background using "background" circuit scope
      const circuitOpen = isUpstreamCircuitOpen("background");
      if (!circuitOpen && !revalidatingKeys.has(edgeCacheUrl)) {
        revalidatingKeys.add(edgeCacheUrl);
        const swrStart = Date.now();
        ctx.waitUntil(
          fetchUpstreamJson(upstreamUrl, { retries: 0, env, circuitScope: "background" })
            .then(async (fresh) => {
              if (!fresh.ok) {
                emitLog("warn", {
                  event: "swr_refresh",
                  route: routeName,
                  status: fresh.status,
                  reason: fresh.reason,
                  viaRelay: fresh.viaRelay,
                  ms: Date.now() - swrStart,
                });
                return;
              }
              const nowMs = Date.now();
              putIsolateStaleEntry(edgeCacheUrl, fresh.text, nowMs, route.staleSeconds);
              await cache
                .put(edgeCacheKey, buildEdgeCacheResponse(fresh.text, route, nowMs, "EDGE-CACHE"))
                .catch(() => {});
              if (route.useKv && env.MARKET_CACHE) {
                await env.MARKET_CACHE.put(kvKey, fresh.text, {
                  expirationTtl: Math.max(60, route.staleSeconds),
                }).catch(() => {});
              }
              maybeFeedBenchmarkCacheFromTimeseries(subPath, upstreamUrl, fresh.parsed, env, ctx);
              emitLog("info", {
                event: "swr_refresh",
                route: routeName,
                status: 200,
                viaRelay: fresh.viaRelay,
                ms: Date.now() - swrStart,
              });
            })
            .catch(() => {})
            .finally(() => {
              revalidatingKeys.delete(edgeCacheUrl);
            }),
        );
      }

      const staleTag = circuitOpen ? "STALE-CIRCUIT-OPEN" : "STALE-REVALIDATING";
      emitLog("info", {
        event: "api_proxy",
        route: routeName,
        cache: staleTag,
        status: 200,
        ms: Date.now() - startedAt,
      });
      return new Response(hitText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Proxy-Cache": staleTag,
        },
      });
    }
  }

  // 2. Check KV for static routes (categories) and backfill Edge Cache on hit
  if (route.useKv && env.MARKET_CACHE) {
    const cachedText = await env.MARKET_CACHE.get(kvKey, "text").catch(() => null);
    if (cachedText) {
      putIsolateStaleEntry(edgeCacheUrl, cachedText, Date.now(), route.staleSeconds);
      if (cache) {
        ctx.waitUntil(
          cache
            .put(edgeCacheKey, buildEdgeCacheResponse(cachedText, route, Date.now(), "EDGE-CACHE"))
            .catch(() => {}),
        );
      }
      emitLog("info", {
        event: "api_proxy",
        route: routeName,
        cache: "KV-HIT",
        status: 200,
        ms: Date.now() - startedAt,
      });
      return new Response(cachedText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${route.ttlSeconds}`,
          "X-Proxy-Cache": "KV-HIT",
        },
      });
    }
  }

  // 2.5. Bounded isolate L0 stale cache fallback when interactive circuit is open
  const isolateFallback = getIsolateStaleEntry(edgeCacheUrl);
  if (isolateFallback && isUpstreamCircuitOpen("interactive")) {
    emitLog("info", {
      event: "api_proxy",
      route: routeName,
      cache: "STALE-CIRCUIT-OPEN",
      status: 200,
      ms: Date.now() - startedAt,
    });
    return new Response(isolateFallback.text, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Proxy-Cache": "STALE-CIRCUIT-OPEN",
      },
    });
  }

  const hasOptionFilter = reqUrl.searchParams.has("option");
  const timeoutMs =
    (subPath === "items/grouped" || subPath === "items/grouped/options") && hasOptionFilter
      ? 12_000
      : 9_000;

  const upstream = await fetchUpstreamJson(upstreamUrl, {
    retries: 1,
    timeoutMs,
    env,
    signal: request.signal,
  });
  if (request.signal.aborted || upstream.status === 499) {
    emitLog("info", {
      event: "api_proxy",
      route: routeName,
      cache: "ABORTED",
      status: 499,
      ms: Date.now() - startedAt,
    });
    return jsonResponse({ error: "Request aborted", reason: "aborted" }, 499);
  }
  if (!upstream.ok) {
    if (isolateFallback && upstream.status !== 400) {
      const staleTag = upstream.circuitOpen ? "STALE-CIRCUIT-OPEN" : "STALE-ON-ERROR";
      emitLog("warn", {
        event: "api_proxy",
        route: routeName,
        cache: staleTag,
        status: 200,
        reason: upstream.reason ?? "upstream_error",
        upstreamStatus: upstream.status,
        viaRelay: Boolean(upstream.viaRelay),
        ms: Date.now() - startedAt,
      });
      return new Response(isolateFallback.text, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Proxy-Cache": staleTag,
        },
      });
    }

    const httpStatus =
      upstream.status === 429
        ? 429
        : upstream.status === 504
          ? 504
          : upstream.status === 400
            ? 400
            : 502;
    const retryAfterSeconds =
      httpStatus === 429
        ? (upstream.retryAfterSeconds ?? getUpstreamCircuitRetryAfterSeconds("interactive")) || undefined
        : undefined;
    emitLog(
      httpStatus >= 500 ? "error" : "warn",
      {
        event: "api_proxy",
        route: routeName,
        cache: "ERROR",
        status: httpStatus,
        reason: upstream.reason ?? "upstream_error",
        upstreamStatus: upstream.status,
        viaRelay: Boolean(upstream.viaRelay),
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        ms: Date.now() - startedAt,
      },
      env,
      ctx,
    );
    return jsonResponse(
      {
        error: "Upstream marketplace request failed",
        reason: upstream.reason ?? "upstream_error",
        upstreamStatus: upstream.status,
        viaRelay: Boolean(upstream.viaRelay),
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      },
      httpStatus,
      0,
      retryAfterSeconds ? { "Retry-After": String(retryAfterSeconds) } : undefined,
    );
  }

  const nowMs = Date.now();
  putIsolateStaleEntry(edgeCacheUrl, upstream.text, nowMs, route.staleSeconds);
  const missTag = upstream.viaRelay ? "RELAY-MISS" : "MISS";
  emitLog(
    "info",
    {
      event: "api_proxy",
      route: routeName,
      cache: missTag,
      status: 200,
      viaRelay: Boolean(upstream.viaRelay),
      ms: nowMs - startedAt,
    },
    env,
    ctx,
  );
  const response = new Response(upstream.text, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${route.ttlSeconds}`,
      "X-Proxy-Cache": missTag,
    },
  });

  if (route.useKv && env.MARKET_CACHE) {
    ctx.waitUntil(
      env.MARKET_CACHE.put(kvKey, upstream.text, {
        expirationTtl: Math.max(60, route.staleSeconds),
      }).catch(() => {}),
    );
  }
  if (cache) {
    ctx.waitUntil(
      cache
        .put(edgeCacheKey, buildEdgeCacheResponse(upstream.text, route, nowMs, "EDGE-CACHE"))
        .catch(() => {}),
    );
  }
  maybeFeedBenchmarkCacheFromTimeseries(subPath, upstreamUrl, upstream.parsed, env, ctx);

  return response;
}

const ITEMS_ASSET_RE = /\/assets\/gameinfo-items-[A-Za-z0-9_-]+\.json/;
const VIRTUAL_ITEMS_JS_RE = /\/assets\/_virtual_gameinfo-items-url-[A-Za-z0-9_-]+\.js/;
const ITEMS_FILE_IN_JS_RE = /gameinfo-items-[A-Za-z0-9_-]+\.json/;

async function discoverGameinfoItemsUrl(env: PagesEnv): Promise<string> {
  if (env.MARKET_CACHE) {
    const cachedUrl = await env.MARKET_CACHE.get("dict:items:url", "text");
    if (cachedUrl) return cachedUrl;
  }

  try {
    const htmlRes = await fetch(`${UPSTREAM_BASE}/zh-tw/market`, {
      headers: {
        Accept: "text/html",
        "User-Agent": "PUMS-Market-Companion/1.0",
      },
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const directMatch = ITEMS_ASSET_RE.exec(html);
      if (directMatch) {
        const discovered = `${UPSTREAM_BASE}${directMatch[0]}`;
        if (env.MARKET_CACHE) {
          await env.MARKET_CACHE.put("dict:items:url", discovered, { expirationTtl: 21600 });
        }
        return discovered;
      }
      const virtualMatch = VIRTUAL_ITEMS_JS_RE.exec(html);
      if (virtualMatch) {
        const jsRes = await fetch(`${UPSTREAM_BASE}${virtualMatch[0]}`, {
          headers: { "User-Agent": "PUMS-Market-Companion/1.0" },
        });
        if (jsRes.ok) {
          const jsText = await jsRes.text();
          const fileMatch = ITEMS_FILE_IN_JS_RE.exec(jsText);
          if (fileMatch) {
            const discovered = `${UPSTREAM_BASE}/assets/${fileMatch[0]}`;
            if (env.MARKET_CACHE) {
              await env.MARKET_CACHE.put("dict:items:url", discovered, { expirationTtl: 21600 });
            }
            return discovered;
          }
        }
      }
    }
  } catch {
    // Fallback below
  }

  const fallbackPath = env.GAMEINFO_ITEMS_PATH || "/assets/gameinfo-items-DFB6Qaax.json";
  return fallbackPath.startsWith("http") ? fallbackPath : `${UPSTREAM_BASE}${fallbackPath}`;
}

export async function handleImageProxy(
  request: Request,
  ctx: WaitUntilContext,
): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  const reqUrl = new URL(request.url);
  const file = reqUrl.searchParams.get("file")?.trim() ?? "";
  if (
    !file ||
    file.length > 180 ||
    file.includes("/") ||
    file.includes("\\") ||
    file.includes("..") ||
    file.includes("?") ||
    file.includes("#") ||
    file.includes("\0") ||
    !/\.(png|webp|jpe?g)$/i.test(file)
  ) {
    return jsonResponse({ error: "Invalid image filename" }, 400);
  }

  const cache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(
    new URL(`/api/dict/image?file=${encodeURIComponent(file)}`, request.url).toString(),
    { method: "GET" },
  );
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const upstreamUrl = `${UPSTREAM_BASE}/images/items/${encodeURIComponent(file)}`;
  const res = await fetch(upstreamUrl, {
    method: "GET",
    headers: {
      "User-Agent": "PUMS-Market-Companion/1.0",
    },
  });
  const contentType = res.headers.get("content-type") ?? "";
  const lowerCt = contentType.toLowerCase();
  if (!res.ok || !lowerCt.startsWith("image/") || lowerCt.includes("svg")) {
    return jsonResponse({ error: "Image not found" }, 404);
  }

  const response = new Response(res.body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=604800, immutable",
      "X-Proxy-Cache": "MISS",
    },
  });

  if (cache) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  }
  return response;
}

export async function handleDictProxy(
  name: string,
  request: Request,
  env: PagesEnv,
  ctx: WaitUntilContext,
): Promise<Response> {
  if (name === "image") {
    return handleImageProxy(request, ctx);
  }
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  if (name !== "name-locale" && name !== "items") {
    return jsonResponse({ error: "Unknown dictionary" }, 404);
  }

  const cache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(new URL(`/api/dict/${name}`, request.url).toString(), {
    method: "GET",
  });
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) return hit;
  }

  const kvKey = `dict:payload:${name}`;
  if (env.MARKET_CACHE) {
    const cached = await env.MARKET_CACHE.get(kvKey, "text").catch(() => null);
    if (cached) {
      const kvRes = new Response(cached, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
          "X-Proxy-Cache": "KV-HIT",
        },
      });
      if (cache) {
        ctx.waitUntil(cache.put(cacheKey, kvRes.clone()).catch(() => {}));
      }
      return kvRes;
    }
  }

  const targetUrl =
    name === "name-locale"
      ? `${UPSTREAM_BASE}/gameinfo/name-locale.json`
      : await discoverGameinfoItemsUrl(env);

  let res: Response;
  try {
    res = await fetch(targetUrl, {
      signal: AbortSignal.timeout(10000),
      headers: {
        Accept: "application/json",
        "User-Agent": "PUMS-Market-Companion/1.0",
      },
    });
  } catch {
    if (name === "items" && env.MARKET_CACHE) {
      ctx.waitUntil(env.MARKET_CACHE.delete("dict:items:url").catch(() => {}));
    }
    return jsonResponse({ error: "Failed to fetch upstream dictionary" }, 502);
  }

  if (!res.ok) {
    if (name === "items" && env.MARKET_CACHE) {
      ctx.waitUntil(env.MARKET_CACHE.delete("dict:items:url").catch(() => {}));
    }
    return jsonResponse({ error: "Failed to fetch upstream dictionary" }, 502);
  }
  const text = await res.text();
  // Validate JSON before caching; invalidate cached asset URL if stale SPA HTML returned
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (name === "items" && !Array.isArray(parsed.items)) {
      if (env.MARKET_CACHE) {
        ctx.waitUntil(env.MARKET_CACHE.delete("dict:items:url").catch(() => {}));
      }
      return jsonResponse({ error: "Invalid items dictionary payload" }, 502);
    }
  } catch {
    if (name === "items" && env.MARKET_CACHE) {
      ctx.waitUntil(env.MARKET_CACHE.delete("dict:items:url").catch(() => {}));
    }
    return jsonResponse({ error: "Malformed dictionary JSON" }, 502);
  }

  const response = new Response(text, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
      "X-Proxy-Cache": "MISS",
    },
  });

  if (env.MARKET_CACHE) {
    ctx.waitUntil(env.MARKET_CACHE.put(kvKey, text, { expirationTtl: 86400 }).catch(() => {}));
    if (name === "items") {
      const iconMap = buildIconMapPayloadFromRaw(text);
      if (iconMap) {
        ctx.waitUntil(
          env.MARKET_CACHE.put(ICON_MAP_KV_KEY, JSON.stringify(iconMap), {
            expirationTtl: 86400,
          }).catch(() => {}),
        );
      }
    }
  }
  if (cache) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  }

  return response;
}
