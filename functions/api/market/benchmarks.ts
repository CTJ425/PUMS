import type { BenchmarkEntry, TimeseriesResponse } from "../../../shared/types.ts";
import {
  UPSTREAM_BASE,
  fetchUpstreamJson,
  jsonResponse,
  type PagesEnv,
  type WaitUntilContext,
} from "../_lib/upstream.ts";

const KV_TTL_SECONDS = 600;
const EDGE_CACHE_SECONDS = 300;
const MAX_ITEMS_PER_REQUEST = 10;
const UPSTREAM_CONCURRENCY = 1;
const UPSTREAM_GAP_MS = 90;

interface RequestedItem {
  itemMainType: string;
  itemSubType: string | null;
  itemCode: string;
}

function parseItemsParam(raw: string | null): RequestedItem[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: RequestedItem[] = [];

  for (const token of raw.split(",")) {
    const parts = token.trim().split(":");
    if (parts.length < 3) continue;
    const [itemMainType, rawSub, itemCode] = parts;
    if (!itemMainType || !itemCode) continue;
    const itemSubType = rawSub && rawSub !== "_" ? rawSub : null;
    if (seen.has(itemCode)) continue;
    seen.add(itemCode);
    result.push({ itemMainType, itemSubType, itemCode });
    if (result.length >= MAX_ITEMS_PER_REQUEST) break;
  }
  return result;
}

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      results[idx] = await tasks[idx]();
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()),
  );
  return results;
}

function summarizeTimeseries(ts: TimeseriesResponse | null): BenchmarkEntry {
  if (!ts || !Array.isArray(ts.points) || ts.points.length === 0) {
    return { avgPrice30d: null, sampleDays: 0 };
  }
  const medians = ts.points
    .map((p) => p.medianPrice)
    .filter((v) => Number.isFinite(v) && v > 0);
  if (medians.length === 0) {
    return { avgPrice30d: null, sampleDays: 0 };
  }
  const avg = Math.round(medians.reduce((sum, v) => sum + v, 0) / medians.length);
  return { avgPrice30d: avg, sampleDays: medians.length };
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env, waitUntil }) => {
  const ctx: WaitUntilContext = { waitUntil };
  const reqUrl = new URL(request.url);
  const requested = parseItemsParam(reqUrl.searchParams.get("items"));

  if (requested.length === 0) {
    return jsonResponse({ benchmarks: {} }, 200, 60);
  }

  const edgeCache = (caches as unknown as { default?: Cache }).default;
  const benchmarks: Record<string, BenchmarkEntry> = {};
  const misses: RequestedItem[] = [];

  // 1. Check KV or Cloudflare Edge Cache per itemCode (600s TTL)
  const cacheChecks = await Promise.all(
    requested.map(async (item) => {
      const kvKey = `bench:v1:30d:${item.itemMainType}:${item.itemCode}`;
      if (env.MARKET_CACHE) {
        const cached = (await env.MARKET_CACHE.get(kvKey, "json")) as BenchmarkEntry | null;
        if (cached && typeof cached === "object" && "avgPrice30d" in cached) {
          return { item, cached };
        }
      }
      if (edgeCache) {
        const cacheReq = new Request(new URL(`/cache/${kvKey}`, reqUrl.origin).toString());
        const hit = await edgeCache.match(cacheReq);
        if (hit) {
          const cached = (await hit.json().catch(() => null)) as BenchmarkEntry | null;
          if (cached && typeof cached === "object" && "avgPrice30d" in cached) {
            return { item, cached };
          }
        }
      }
      return { item, cached: null };
    }),
  );

  for (const { item, cached } of cacheChecks) {
    if (cached) {
      benchmarks[item.itemCode] = cached;
    } else {
      misses.push(item);
    }
  }

  // 2. Fetch upstream 30-day timeseries for misses only (paced to avoid upstream 429/503)
  if (misses.length > 0) {
    let rateLimited = false;
    await runWithConcurrency(
      misses.map((item, idx) => async () => {
        if (rateLimited) return;
        if (idx > 0) {
          await new Promise((r) => setTimeout(r, UPSTREAM_GAP_MS));
        }
        const qs = new URLSearchParams({
          itemCode: item.itemCode,
          itemMainType: item.itemMainType,
          days: "30",
        });
        if (item.itemSubType) qs.set("itemSubType", item.itemSubType);
        const url = `${UPSTREAM_BASE}/api/marketplace/items/stats/timeseries?${qs.toString()}`;
        const res = await fetchUpstreamJson(url);

        if (res.status === 403 || res.status === 429 || res.status === 503) {
          rateLimited = true;
          return;
        }
        if (!res.ok || !res.parsed || res.parsed.code !== "SUCCESS") {
          benchmarks[item.itemCode] = { avgPrice30d: null, sampleDays: 0 };
          return;
        }

        const entry = summarizeTimeseries(res.parsed.data as TimeseriesResponse);
        benchmarks[item.itemCode] = entry;

        const kvKey = `bench:v1:30d:${item.itemMainType}:${item.itemCode}`;
        const bodyText = JSON.stringify(entry);
        if (env.MARKET_CACHE) {
          ctx.waitUntil(
            env.MARKET_CACHE.put(kvKey, bodyText, {
              expirationTtl: KV_TTL_SECONDS,
            }),
          );
        }
        if (edgeCache) {
          const cacheReq = new Request(new URL(`/cache/${kvKey}`, reqUrl.origin).toString());
          ctx.waitUntil(
            edgeCache.put(
              cacheReq,
              new Response(bodyText, {
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": `public, max-age=${KV_TTL_SECONDS}`,
                },
              }),
            ),
          );
        }
      }),
      UPSTREAM_CONCURRENCY,
    );
  }

  return jsonResponse({ benchmarks }, 200, EDGE_CACHE_SECONDS);
};
