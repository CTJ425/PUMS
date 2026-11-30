import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchUpstreamJson,
  handleMarketProxy,
  isUpstreamCircuitOpen,
  resetUpstreamCircuitBreaker,
  type PagesEnv,
} from "../upstream.ts";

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

describe("upstream cache, single-flight, circuit breaker & relay (EGM Phase 1 & 2)", () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = (globalThis as { caches?: unknown }).caches;
  let memoryCache: MemoryCache;

  beforeEach(() => {
    memoryCache = new MemoryCache();
    (globalThis as { caches?: unknown }).caches = { default: memoryCache };
    resetUpstreamCircuitBreaker();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as { caches?: unknown }).caches = originalCaches;
    resetUpstreamCircuitBreaker();
    vi.restoreAllMocks();
  });

  it("retries once on fast 503, does NOT retry 429, and opens the circuit breaker", async () => {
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
    expect(isUpstreamCircuitOpen()).toBe(false);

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
    expect(isUpstreamCircuitOpen()).toBe(true);

    // Subsequent call while circuit is open short-circuits without calling fetch
    const shortCircuitRes = await fetchUpstreamJson(
      "https://rebirth-maple.com/api/marketplace/categories",
    );
    expect(shortCircuitRes.ok).toBe(false);
    expect(shortCircuitRes.circuitOpen).toBe(true);
    expect(rateLimitMock).toHaveBeenCalledTimes(1);
  });

  it("isolates background 429 circuit breaker from interactive queries (asymmetric yield)", async () => {
    const rateLimitMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: "RATE_LIMIT" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    globalThis.fetch = rateLimitMock as unknown as typeof fetch;

    // Background 429 opens background bucket ONLY
    const bgRes = await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", {
      circuitScope: "background",
      retries: 0,
    });
    expect(bgRes.status).toBe(429);
    expect(isUpstreamCircuitOpen("background")).toBe(true);
    expect(isUpstreamCircuitOpen("interactive")).toBe(false);

    // Interactive request is NOT blocked by background 429
    const okMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: "SUCCESS", data: { closed: false } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = okMock as unknown as typeof fetch;

    const interactiveRes = await fetchUpstreamJson(
      "https://rebirth-maple.com/api/marketplace/status",
      { circuitScope: "interactive", retries: 0 },
    );
    expect(interactiveRes.ok).toBe(true);
    expect(okMock).toHaveBeenCalledTimes(1);

    // Conversely, interactive 429 causes BOTH interactive AND background to yield
    resetUpstreamCircuitBreaker();
    globalThis.fetch = rateLimitMock as unknown as typeof fetch;
    await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", {
      circuitScope: "interactive",
      retries: 0,
    });
    expect(isUpstreamCircuitOpen("interactive")).toBe(true);
    expect(isUpstreamCircuitOpen("background")).toBe(true);
  });

  it("does NOT retry TimeoutError (prevents 20s timeout black hole)", async () => {
    const timeoutErr = new DOMException("The operation timed out", "TimeoutError");
    const fetchMock = vi.fn().mockRejectedValue(timeoutErr);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", {
      retries: 2,
      timeoutMs: 1000,
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(504);
    expect(res.reason).toBe("timeout");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("coalesces concurrent identical fetches via isolate Single-Flight", async () => {
    let resolveFetch!: (val: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const url = "https://rebirth-maple.com/api/marketplace/items/grouped?size=20";
    const p1 = fetchUpstreamJson(url);
    const p2 = fetchUpstreamJson(url);

    resolveFetch(
      new Response(JSON.stringify({ code: "SUCCESS", data: { items: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("routes through CF Tunnel Egress Relay and falls back to direct upstream if relay is down", async () => {
    const env: PagesEnv = {
      UPSTREAM_RELAY_URL: "https://relay.example.com",
      UPSTREAM_RELAY_SECRET: "super-secret",
    };

    // 1. Relay healthy
    const relayOkMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: "SUCCESS", data: { closed: false } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = relayOkMock as unknown as typeof fetch;

    const r1 = await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", { env });
    expect(r1.ok).toBe(true);
    expect(r1.viaRelay).toBe(true);
    expect(relayOkMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = relayOkMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe("https://relay.example.com/api/marketplace/status");
    expect((calledInit.headers as Record<string, string>)["X-Relay-Secret"]).toBe("super-secret");

    // 2. Relay offline (530 Cloudflare Tunnel error) -> automatically falls back to direct upstream
    const fallbackMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Tunnel offline", { status: 530 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "SUCCESS", data: { closed: false } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    globalThis.fetch = fallbackMock as unknown as typeof fetch;

    const r2 = await fetchUpstreamJson("https://rebirth-maple.com/api/marketplace/status", {
      env,
      skipSingleFlight: true,
    });
    expect(r2.ok).toBe(true);
    expect(r2.viaRelay).toBe(false);
    expect(fallbackMock).toHaveBeenCalledTimes(2);
    expect((fallbackMock.mock.calls[1] as [string])[0]).toBe(
      "https://rebirth-maple.com/api/marketplace/status",
    );
  });

  it("serves application-level SWR from single same-origin edge cache key and revalidates in background", async () => {
    const payloadV1 = JSON.stringify({ code: "SUCCESS", data: { items: [{ itemCode: "111" }] } });
    const payloadV2 = JSON.stringify({ code: "SUCCESS", data: { items: [{ itemCode: "222" }] } });
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(payloadV1, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const env: PagesEnv = {};
    const req = new Request(
      "https://market.example.com/api/market/items/grouped?itemCategory=EQUIPMENT_WEAPON&size=20",
    );

    // 1. Initial MISS stores single same-origin edge cache entry with X-Fetched-At
    const firstRes = await handleMarketProxy("items/grouped", req, env, ctx);
    await Promise.all(pending.splice(0));
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("X-Proxy-Cache")).toBe("MISS");

    const keys = [...memoryCache.store.keys()];
    expect(keys.length).toBe(1);
    expect(keys[0].startsWith("https://market.example.com/_edge-cache/market/items/grouped")).toBe(
      true,
    );

    // 2. Fresh hit returns EDGE-HIT without calling upstream
    const freshHit = await handleMarketProxy("items/grouped", req, env, ctx);
    expect(freshHit.headers.get("X-Proxy-Cache")).toBe("EDGE-HIT");
    expect(await freshHit.text()).toBe(payloadV1);

    // 3. Age the cached entry past ttlSeconds (45s) -> returns STALE-REVALIDATING immediately & refreshes in background
    const agedEntry = new Response(payloadV1, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=600",
        "X-Fetched-At": String(Date.now() - 120_000),
      },
    });
    memoryCache.store.set(keys[0], agedEntry);

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(payloadV2, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const staleRes = await handleMarketProxy("items/grouped", req, env, ctx);
    expect(staleRes.status).toBe(200);
    expect(staleRes.headers.get("X-Proxy-Cache")).toBe("STALE-REVALIDATING");
    expect(await staleRes.text()).toBe(payloadV1);

    // Wait for background revalidation -> next request gets fresh payloadV2!
    await Promise.all(pending.splice(0));
    const refreshedRes = await handleMarketProxy("items/grouped", req, env, ctx);
    expect(refreshedRes.headers.get("X-Proxy-Cache")).toBe("EDGE-HIT");
    expect(await refreshedRes.text()).toBe(payloadV2);
  });
});
