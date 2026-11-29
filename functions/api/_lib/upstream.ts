import type { UpstreamEnvelope } from "../../../shared/types.ts";

export interface PagesEnv {
  MARKET_CACHE?: KVNamespace;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  WATCHLIST_WRITE_KEY?: string;
  GAMEINFO_ITEMS_PATH?: string;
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
    staleSeconds: 600,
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
    ]),
  },
  "items/grouped/options": {
    upstreamPath: "/api/marketplace/items/grouped/options",
    ttlSeconds: 45,
    staleSeconds: 600,
    maxSize: 100,
    allowedParams: new Set([
      "itemCode",
      "itemMainType",
      "itemSubType",
      "cursor",
      "size",
      "option",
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

export function jsonResponse(body: unknown, status = 200, cacheSeconds = 0): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  };
  if (cacheSeconds > 0) {
    headers["Cache-Control"] = `public, max-age=${cacheSeconds}`;
  } else {
    headers["Cache-Control"] = "no-store";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

const MAX_PROXY_PARAM_LENGTH = 256;
const MAX_COMPLEX_EXTRA_LENGTH = 2048;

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
    } else {
      clean.set(key, val);
    }
  }
  const qs = clean.toString();
  return `${UPSTREAM_BASE}${route.upstreamPath}${qs ? `?${qs}` : ""}`;
}

export interface UpstreamFetchOptions {
  timeoutMs?: number;
  retries?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export async function fetchUpstreamJson(
  url: string,
  options?: UpstreamFetchOptions,
): Promise<{
  ok: boolean;
  status: number;
  text: string;
  parsed: UpstreamEnvelope<unknown> | null;
}> {
  const timeoutMs = options?.timeoutMs ?? 10000;
  const maxRetries = Math.max(0, options?.retries ?? 1);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await sleep(350 + Math.floor(Math.random() * 250));
    }

    let res: Response;
    let text = "";
    try {
      res = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: "application/json",
          "User-Agent": "PUMS-Market-Companion/1.0",
        },
      });
      text = await res.text();
    } catch {
      if (attempt < maxRetries) continue;
      return { ok: false, status: 502, text: "", parsed: null };
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.toLowerCase().includes("application/json")) {
      if (attempt < maxRetries && isRetryableStatus(res.status)) continue;
      return { ok: false, status: res.status, text, parsed: null };
    }

    try {
      const parsed = JSON.parse(text) as UpstreamEnvelope<unknown>;
      const valid = parsed != null && parsed.code === "SUCCESS";
      return { ok: valid, status: res.status, text, parsed };
    } catch {
      if (attempt < maxRetries) continue;
      return { ok: false, status: 502, text, parsed: null };
    }
  }

  return { ok: false, status: 502, text: "", parsed: null };
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export async function handleMarketProxy(
  subPath: string,
  request: Request,
  env: PagesEnv,
  ctx: WaitUntilContext,
): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  const route = MARKET_ROUTES[subPath];
  if (!route) {
    return jsonResponse({ error: "Unknown market endpoint" }, 404);
  }

  const reqUrl = new URL(request.url);
  const upstreamUrl = buildCanonicalUpstreamUrl(route, reqUrl.searchParams);
  const canonicalSearch = new URL(upstreamUrl).search;
  const kvKey = `market:${upstreamUrl}`;

  if (route.useKv && env.MARKET_CACHE) {
    const cachedText = await env.MARKET_CACHE.get(kvKey, "text").catch(() => null);
    if (cachedText) {
      return new Response(cachedText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${route.ttlSeconds}, stale-while-revalidate=${route.staleSeconds}`,
          "X-Proxy-Cache": "KV-HIT",
        },
      });
    }
  }

  // Use same-origin URLs so Cloudflare Edge Cache reliably caches on custom domains
  const cache = (caches as unknown as { default?: Cache }).default;
  const freshCacheKey = new Request(
    new URL(`/_edge-cache/market/${subPath}${canonicalSearch}`, reqUrl.origin).toString(),
    { method: "GET" },
  );
  const staleCacheKey = new Request(
    new URL(`/_edge-cache/stale/market/${subPath}${canonicalSearch}`, reqUrl.origin).toString(),
    { method: "GET" },
  );

  if (cache) {
    const hit = await cache.match(freshCacheKey).catch(() => undefined);
    if (hit) return hit;
  }

  const upstream = await fetchUpstreamJson(upstreamUrl, { retries: 1 });
  if (!upstream.ok) {
    if (cache) {
      const staleHit = await cache.match(staleCacheKey).catch(() => undefined);
      if (staleHit) {
        const staleText = await staleHit.text();
        return new Response(staleText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Proxy-Cache": "STALE-ON-ERROR",
          },
        });
      }
    }
    return jsonResponse(
      {
        error: "Upstream marketplace request failed",
        upstreamStatus: upstream.status,
      },
      upstream.status === 429 ? 429 : 502,
    );
  }

  const response = new Response(upstream.text, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${route.ttlSeconds}, stale-while-revalidate=${route.staleSeconds}`,
      "X-Proxy-Cache": "MISS",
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
    ctx.waitUntil(cache.put(freshCacheKey, response.clone()).catch(() => {}));
    const staleResponse = new Response(upstream.text, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${route.staleSeconds}`,
        "X-Proxy-Cache": "STALE-BACKUP",
      },
    });
    ctx.waitUntil(cache.put(staleCacheKey, staleResponse).catch(() => {}));
  }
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

  const kvKey = `dict:payload:${name}`;
  if (env.MARKET_CACHE) {
    const cached = await env.MARKET_CACHE.get(kvKey, "text");
    if (cached) {
      return new Response(cached, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
          "X-Proxy-Cache": "KV-HIT",
        },
      });
    }
  }

  const cache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(new URL(`/api/dict/${name}`, request.url).toString(), {
    method: "GET",
  });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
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
  }
  if (cache) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  }

  return response;
}
