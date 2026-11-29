import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchUpstreamJson, handleMarketProxy, type PagesEnv } from "../upstream.ts";

class MemoryCache {
  readonly store = new Map<string, Response>();

  async match(req: Request | string): Promise<Response | undefined> {
    const key = typeof req === "string" ? req : req.url;
    const hit = this.store.get(key);
    return hit ? hit.clone() : undefined;
  }

  async put(req: Request | string, res: Response): Promise<void> {
    const key = typeof req === "string" ? req : req.url;
    this.store.set(key, res.clone());
  }
}

describe("upstream cache & resilience (Option B)", () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = (globalThis as { caches?: unknown }).caches;
  let memoryCache: MemoryCache;

  beforeEach(() => {
    memoryCache = new MemoryCache();
    (globalThis as { caches?: unknown }).caches = { default: memoryCache };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as { caches?: unknown }).caches = originalCaches;
    vi.restoreAllMocks();
  });

  it("retries once on transient 503 and succeeds without retrying 429", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Service Unavailable", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "SUCCESS", data: { ok: true } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const okRes = await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", {
      retries: 1,
      timeoutMs: 2000,
    });
    expect(okRes.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const rateLimitMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: "RATE_LIMIT" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = rateLimitMock as unknown as typeof fetch;

    const rlRes = await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", {
      retries: 1,
      timeoutMs: 2000,
    });
    expect(rlRes.ok).toBe(false);
    expect(rlRes.status).toBe(429);
    expect(rateLimitMock).toHaveBeenCalledTimes(1);
  });

  it("stores same-origin edge cache keys and falls back to stale cache on upstream 429", async () => {
    const payload = JSON.stringify({ code: "SUCCESS", data: { items: [{ itemCode: "123" }] } });
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(payload, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const env: PagesEnv = {};
    const req = new Request(
      "https://market.example.com/api/market/items/grouped?itemCategory=EQUIPMENT_WEAPON&size=20",
    );

    // 1. Initial MISS populates both fresh and stale same-origin cache keys
    const firstRes = await handleMarketProxy("items/grouped", req, env, ctx);
    await Promise.all(pending);

    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("X-Proxy-Cache")).toBe("MISS");
    const keys = [...memoryCache.store.keys()];
    expect(keys.some((k) => k.startsWith("https://market.example.com/_edge-cache/market/items/grouped"))).toBe(true);
    expect(keys.some((k) => k.startsWith("https://market.example.com/_edge-cache/stale/market/items/grouped"))).toBe(true);

    // 2. Expire only the fresh key while keeping the stale backup, then simulate upstream 429
    for (const key of keys) {
      if (key.includes("/_edge-cache/market/")) {
        memoryCache.store.delete(key);
      }
    }
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("Too Many Requests", { status: 429 }),
    ) as unknown as typeof fetch;

    const fallbackRes = await handleMarketProxy("items/grouped", req, env, ctx);
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("X-Proxy-Cache")).toBe("STALE-ON-ERROR");
    expect(fallbackRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await fallbackRes.text()).toBe(payload);
  });
});
