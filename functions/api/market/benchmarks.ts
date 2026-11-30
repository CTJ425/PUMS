import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import { normalizeExtra, buildTimeseriesExtraParams } from "../../../shared/extraKeys.ts";
import { computePeriodAvgMedian } from "../../../shared/marketMath.ts";
import type { BenchmarkEntry, TimeseriesResponse } from "../../../shared/types.ts";
import { runWithConcurrency } from "../_lib/concurrency.ts";
import { emitLog } from "../_lib/logger.ts";
import { getBenchmarkCacheBatch, upsertBenchmarkCacheBatch } from "../_lib/supabaseCache.ts";
import {
  UPSTREAM_BASE,
  fetchUpstreamJson,
  jsonResponse,
  type PagesEnv,
  type WaitUntilContext,
} from "../_lib/upstream.ts";

const SUPABASE_FRESH_MS = 6 * 3600 * 1000; // 6 hours fresh window in Supabase L2
const EDGE_CACHE_SECONDS = 3600; // 1 hour Edge Cache L1
const MAX_ITEMS_PER_REQUEST = 10;
const UPSTREAM_CONCURRENCY = 1;
const UPSTREAM_GAP_MS = 180;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface RequestedItemInput {
  itemMainType?: unknown;
  itemSubType?: unknown;
  itemCode?: unknown;
  extra?: unknown;
}

interface ValidatedRequestedItem {
  canonicalKey: string;
  edgeKey: string;
  itemMainType: string;
  itemSubType: string | null;
  itemCode: string;
  normalizedExtra: Record<string, string>;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function parseRequestItems(rawItems: unknown): Promise<ValidatedRequestedItem[]> {
  if (!Array.isArray(rawItems)) return [];
  const seen = new Set<string>();
  const result: ValidatedRequestedItem[] = [];

  for (const entry of rawItems as RequestedItemInput[]) {
    if (!entry || typeof entry !== "object") continue;
    const itemMainType = typeof entry.itemMainType === "string" ? entry.itemMainType.trim() : "";
    const itemCode = typeof entry.itemCode === "string" ? entry.itemCode.trim() : "";
    const rawSub = entry.itemSubType;
    const itemSubType =
      typeof rawSub === "string" && rawSub.trim() && rawSub.trim() !== "_"
        ? rawSub.trim()
        : null;

    if (!SAFE_ID_RE.test(itemMainType) || !SAFE_ID_RE.test(itemCode)) continue;
    if (itemSubType !== null && !SAFE_ID_RE.test(itemSubType)) continue;

    const rawExtra =
      entry.extra && typeof entry.extra === "object" && !Array.isArray(entry.extra)
        ? (entry.extra as Record<string, unknown>)
        : null;
    if (rawExtra && Object.keys(rawExtra).length > 24) continue;
    const normalizedExtra = normalizeExtra(rawExtra);
    if (JSON.stringify(normalizedExtra).length > 2048) continue;
    const canonicalKey = canonicalizeItemKey(itemMainType, itemSubType, itemCode, normalizedExtra);

    if (seen.has(canonicalKey)) continue;
    seen.add(canonicalKey);

    const hash = await sha256Hex(canonicalKey);
    result.push({
      canonicalKey,
      edgeKey: `bench:v2:30d:${hash}`,
      itemMainType,
      itemSubType,
      itemCode,
      normalizedExtra,
    });
    if (result.length >= MAX_ITEMS_PER_REQUEST) break;
  }

  return result;
}

function summarizeTimeseries(ts: TimeseriesResponse | null): BenchmarkEntry {
  const summary = computePeriodAvgMedian(ts?.points);
  return {
    avgPrice30d: summary.avgPrice,
    sampleDays: summary.sampleDays,
  };
}

function isUsableCacheEntry(cached: BenchmarkEntry | null): cached is BenchmarkEntry {
  return Boolean(
    cached &&
      typeof cached === "object" &&
      "avgPrice30d" in cached &&
      !cached.rateLimited,
  );
}

export const onRequestGet: PagesFunction<PagesEnv> = () =>
  jsonResponse({ error: "Method not allowed. Use POST with JSON { items }." }, 405);

export const onRequestPost: PagesFunction<PagesEnv> = async (context) => {
  const startedAt = Date.now();
  const { request, env } = context;
  const ctx: WaitUntilContext = context;
  const reqUrl = new URL(request.url);

  let body: { items?: unknown };
  try {
    body = (await request.json()) as { items?: unknown };
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  if (!Array.isArray(body?.items)) {
    return jsonResponse({ error: "items must be an array" }, 400);
  }

  const requested = await parseRequestItems(body.items);
  if (requested.length === 0) {
    return jsonResponse({ benchmarks: {} }, 200, 0);
  }

  const edgeCache = (caches as unknown as { default?: Cache }).default;
  const benchmarks: Record<string, BenchmarkEntry> = {};
  const edgeMisses: ValidatedRequestedItem[] = [];

  // 1. L1 Edge Cache lookup (fast, per-PoP, zero DB/KV ops)
  const edgeChecks = await Promise.all(
    requested.map(async (item) => {
      if (edgeCache) {
        const cacheReq = new Request(new URL(`/cache/${item.edgeKey}`, reqUrl.origin).toString());
        const hit = await edgeCache.match(cacheReq).catch(() => undefined);
        if (hit) {
          const cached = (await hit.json().catch(() => null)) as BenchmarkEntry | null;
          if (isUsableCacheEntry(cached)) {
            return { item, cached };
          }
        }
      }
      return { item, cached: null };
    }),
  );

  for (const { item, cached } of edgeChecks) {
    if (cached) {
      benchmarks[item.canonicalKey] = cached;
    } else {
      edgeMisses.push(item);
    }
  }

  // 2. L2 Supabase shared cache batch lookup (1 subrequest for all misses, 0 KV writes!)
  const upstreamMisses: ValidatedRequestedItem[] = [];
  const staleByCanonicalKey = new Map<string, BenchmarkEntry>();

  if (edgeMisses.length > 0) {
    const nowMs = Date.now();
    const dbRows = await getBenchmarkCacheBatch(
      env,
      edgeMisses.map((item) => item.canonicalKey),
    );

    for (const item of edgeMisses) {
      const row = dbRows.get(item.canonicalKey);
      if (row && nowMs - row.updatedAtMs < SUPABASE_FRESH_MS) {
        benchmarks[item.canonicalKey] = row.entry;
        if (edgeCache) {
          const cacheReq = new Request(new URL(`/cache/${item.edgeKey}`, reqUrl.origin).toString());
          ctx.waitUntil(
            edgeCache
              .put(
                cacheReq,
                new Response(JSON.stringify(row.entry), {
                  headers: {
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": `public, max-age=${EDGE_CACHE_SECONDS}`,
                  },
                }),
              )
              .catch(() => {}),
          );
        }
      } else {
        if (row) staleByCanonicalKey.set(item.canonicalKey, row.entry);
        upstreamMisses.push(item);
      }
    }
  }

  // 3. Fetch upstream 30-day timeseries for remaining misses (with circuit breaker & stale fallback)
  const newlyFetched: Array<{ canonicalKey: string; entry: BenchmarkEntry }> = [];

  if (upstreamMisses.length > 0) {
    let rateLimited = false;
    await runWithConcurrency(
      upstreamMisses.map((item) => async () => {
        if (request.signal.aborted) return;

        if (rateLimited) {
          const stale = staleByCanonicalKey.get(item.canonicalKey);
          benchmarks[item.canonicalKey] = stale ?? {
            avgPrice30d: null,
            sampleDays: 0,
            rateLimited: true,
          };
          return;
        }

        const qs = new URLSearchParams({
          itemCode: item.itemCode,
          itemMainType: item.itemMainType,
          days: "30",
        });
        if (item.itemSubType) qs.set("itemSubType", item.itemSubType);
        for (const [k, v] of Object.entries(buildTimeseriesExtraParams(item.normalizedExtra))) {
          qs.set(k, v);
        }

        const url = `${UPSTREAM_BASE}/api/marketplace/items/stats/timeseries?${qs.toString()}`;
        const res = await fetchUpstreamJson(url, {
          retries: 0,
          env,
          signal: request.signal,
          circuitScope: "background",
        });

        if (
          res.circuitOpen ||
          res.status === 403 ||
          res.status === 429 ||
          res.status === 503 ||
          res.status >= 500
        ) {
          rateLimited = true;
          const stale = staleByCanonicalKey.get(item.canonicalKey);
          benchmarks[item.canonicalKey] = stale ?? {
            avgPrice30d: null,
            sampleDays: 0,
            rateLimited: true,
          };
          return;
        }

        if (!res.ok || !res.parsed || res.parsed.code !== "SUCCESS") {
          const stale = staleByCanonicalKey.get(item.canonicalKey);
          benchmarks[item.canonicalKey] = stale ?? { avgPrice30d: null, sampleDays: 0 };
          return;
        }

        const entry = summarizeTimeseries(res.parsed.data as TimeseriesResponse);
        benchmarks[item.canonicalKey] = entry;
        newlyFetched.push({ canonicalKey: item.canonicalKey, entry });

        if (edgeCache) {
          const cacheReq = new Request(new URL(`/cache/${item.edgeKey}`, reqUrl.origin).toString());
          ctx.waitUntil(
            edgeCache
              .put(
                cacheReq,
                new Response(JSON.stringify(entry), {
                  headers: {
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": `public, max-age=${EDGE_CACHE_SECONDS}`,
                  },
                }),
              )
              .catch(() => {}),
          );
        }
      }),
      UPSTREAM_CONCURRENCY,
      UPSTREAM_GAP_MS,
    );
  }

  // 4. Single batch upsert into Supabase L2 cache (1 subrequest)
  if (newlyFetched.length > 0) {
    ctx.waitUntil(upsertBenchmarkCacheBatch(env, newlyFetched).catch(() => {}));
  }

  const edgeHits = requested.length - edgeMisses.length;
  const dbHits = edgeMisses.length - upstreamMisses.length;
  const rateLimitedCount = Object.values(benchmarks).filter((b) => b.rateLimited).length;
  emitLog(
    rateLimitedCount > 0 ? "warn" : "info",
    {
      event: "api_benchmarks",
      route: "market/benchmarks",
      status: 200,
      requested: requested.length,
      edgeHits,
      dbHits,
      upstreamFetched: newlyFetched.length,
      rateLimited: rateLimitedCount,
      ms: Date.now() - startedAt,
    },
    env,
    ctx,
  );

  // POST responses are non-cacheable per HTTP spec; client caches in localStorage L0
  return jsonResponse({ benchmarks }, 200, 0);
};
