import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import {
  SPOTLIGHT_JOBS,
  buildSpotlightScopeKey,
  clampSpotlightThreshold,
  defaultSpotlightThreshold,
  evaluateSpotlightVariant,
  filterSpotlightSuperset,
  isSpotlightJobId,
  isSpotlightSlot,
  isSpotlightStatOp,
  matchesJobRequirement,
  type SpotlightJobId,
  type SpotlightResponse,
  type SpotlightSlot,
  type SpotlightStatOp,
  type SpotlightVariant,
} from "../../../shared/spotlight.ts";
import type { GroupedItem, PagedResponse } from "../../../shared/types.ts";
import { runWithConcurrency } from "../_lib/concurrency.ts";
import { emitLog } from "../_lib/logger.ts";
import { getSpotlightSnapshotsBatch, upsertSpotlightSnapshot } from "../_lib/supabaseCache.ts";
import {
  UPSTREAM_BASE,
  fetchUpstreamJson,
  isUpstreamCircuitOpen,
  jsonResponse,
  type CircuitScope,
  type PagesEnv,
  type WaitUntilContext,
} from "../_lib/upstream.ts";

const FRESH_TTL_SECONDS = 600; // 10 minutes fresh window (aligned with Cron pre-warming)
const SWR_MAX_AGE_SECONDS = 3600; // 60 minutes SWR window: serve immediately + background refresh
const BROWSER_CACHE_SECONDS = 60; // Short client HTTP cache so manual rescan picks up fresh data
const PARTIAL_EDGE_TTL_SECONDS = 60;
const REVALIDATE_LOCK_MS = 35_000; // Auto-expires if Cloudflare terminates a >30s waitUntil
const BACKGROUND_SCAN_DEADLINE_MS = 22_000;
const GROUPED_PAGE_SIZE = 50;
const GROUPED_GAP_MS = 180;
const OPTIONS_PAGE_SIZE = 100;
const OPTIONS_CONCURRENCY = 1;
const OPTIONS_GAP_MS = 220;

const revalidatingScopes = new Map<string, number>();

interface GroupedQuerySpec {
  itemCategory: string;
  option: string;
}

interface CandidateEntry {
  base: GroupedItem;
  options: Set<string>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function buildEdgeCacheKey(
  origin: string,
  job: SpotlightJobId,
  slot: SpotlightSlot,
  statOp: SpotlightStatOp,
  statPct: number,
): Request {
  const path = `/api/market/spotlight?job=${job}&slot=${slot}&statOp=${statOp}&statPct=${statPct}`;
  return new Request(new URL(path, origin).toString(), { method: "GET" });
}

function buildStatOptionRange(optionCode: string, op: SpotlightStatOp, pct: number): string | null {
  switch (op) {
    case "gte":
      return `${optionCode}:${pct}:`;
    case "gt":
      return `${optionCode}:${pct + 1}:`;
    case "eq":
      return `${optionCode}:${pct}:${pct}`;
    case "lt":
      return pct <= 1 ? null : `${optionCode}:1:${pct - 1}`;
  }
}

function buildGroupedQueries(
  job: SpotlightJobId,
  slot: SpotlightSlot,
  statOp: SpotlightStatOp,
  statPct: number,
): GroupedQuerySpec[] {
  if (slot === "weapon") {
    const optionCode = job === "magician" ? "20112" : "20011";
    const range = buildStatOptionRange(optionCode, statOp, statPct);
    if (!range) return [];
    return [{ itemCategory: "EQUIPMENT_WEAPON", option: `${range},20301:2:3` }];
  }

  const queries: GroupedQuerySpec[] = [];
  for (const cat of ["EQUIPMENT_ARMOUR", "EQUIPMENT_ACCESSORY"]) {
    for (const stat of SPOTLIGHT_JOBS[job].stats) {
      const option = buildStatOptionRange(stat.optionCode, statOp, statPct);
      if (option) queries.push({ itemCategory: cat, option });
    }
  }
  return queries;
}

function parseCachedSpotlight(raw: string | null): SpotlightResponse | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SpotlightResponse;
    if (parsed && Array.isArray(parsed.variants) && typeof parsed.fetchedAt === "string") {
      return parsed;
    }
  } catch {
    // Ignore malformed cache payload
  }
  return null;
}

function isFreshMs(fetchedAtMs: number): boolean {
  return Date.now() - fetchedAtMs < FRESH_TTL_SECONDS * 1000;
}

function isWithinSwrWindowMs(fetchedAtMs: number): boolean {
  return Date.now() - fetchedAtMs < SWR_MAX_AGE_SECONDS * 1000;
}

function buildStaleResponse(payload: SpotlightResponse, cacheTag = "STALE-ON-ERROR"): Response {
  return new Response(JSON.stringify({ ...payload, stale: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Proxy-Cache": cacheTag,
    },
  });
}

function buildEdgePayload(jsonText: string, maxAgeSeconds = SWR_MAX_AGE_SECONDS): Response {
  return new Response(jsonText, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${maxAgeSeconds}`,
    },
  });
}

interface LiveScanResult {
  body: SpotlightResponse | null;
  aborted: boolean;
  clientAborted: boolean;
  rateLimitedStatus: number | null;
}

async function runLiveSpotlightScan(params: {
  job: SpotlightJobId;
  slot: SpotlightSlot;
  statOp: SpotlightStatOp;
  statPct: number;
  env: PagesEnv;
  signal?: AbortSignal;
  circuitScope: CircuitScope;
}): Promise<LiveScanResult> {
  const { job, slot, statOp, statPct, env, signal, circuitScope } = params;
  const queries = buildGroupedQueries(job, slot, statOp, statPct);
  const candidateMap = new Map<string, CandidateEntry>();
  let rateLimitedStatus: number | null = null;

  for (let i = 0; i < queries.length; i++) {
    if (signal?.aborted) {
      return { body: null, aborted: true, clientAborted: true, rateLimitedStatus: null };
    }
    if (i > 0) await sleep(GROUPED_GAP_MS);

    const spec = queries[i];
    const qs = new URLSearchParams({
      itemCategory: spec.itemCategory,
      option: spec.option,
      sort: "PRICE_ASC",
      size: String(GROUPED_PAGE_SIZE),
    });
    const upstreamUrl = `${UPSTREAM_BASE}/api/marketplace/items/grouped?${qs.toString()}`;
    const res = await fetchUpstreamJson(upstreamUrl, {
      retries: 0,
      env,
      signal,
      circuitScope,
    });

    if (res.circuitOpen || res.status === 403 || res.status === 429 || res.status === 503) {
      rateLimitedStatus = res.status || 429;
      break;
    }
    if (!res.ok || !res.parsed) {
      rateLimitedStatus = res.status || 502;
      continue;
    }

    const payload = res.parsed.data as PagedResponse<GroupedItem>;
    for (const item of payload.items ?? []) {
      if (!matchesJobRequirement(item.itemRequirement?.jobs, job, slot, item.itemSubType)) continue;
      const baseKey = `${item.itemMainType}:${item.itemSubType ?? ""}:${item.itemCode}`;
      const existing = candidateMap.get(baseKey);
      if (!existing) {
        candidateMap.set(baseKey, { base: item, options: new Set([spec.option]) });
      } else {
        existing.options.add(spec.option);
        if (item.minPrice < existing.base.minPrice) {
          existing.base = item;
        }
      }
    }
  }

  if (rateLimitedStatus != null && candidateMap.size === 0) {
    return { body: null, aborted: true, clientAborted: false, rateLimitedStatus };
  }

  const sortedCandidates = [...candidateMap.values()].toSorted(
    (a, b) => a.base.minPrice - b.base.minPrice,
  );
  const maxCandidates = job === "magician" && slot === "weapon" ? 12 : 10;
  const truncated = sortedCandidates.length > maxCandidates;
  const picked = sortedCandidates.slice(0, maxCandidates);

  let aborted = rateLimitedStatus != null;

  const optionBatches = aborted
    ? []
    : await runWithConcurrency(
        picked.map((entry) => async () => {
          if (aborted || signal?.aborted) return [] as GroupedItem[];
          const qs = new URLSearchParams({
            itemCode: entry.base.itemCode,
            itemMainType: entry.base.itemMainType,
            sort: "PRICE_ASC",
            size: String(OPTIONS_PAGE_SIZE),
          });
          if (entry.base.itemSubType) {
            qs.set("itemSubType", entry.base.itemSubType);
          }
          if (entry.options.size === 1) {
            qs.set("option", [...entry.options][0]);
          }
          const url = `${UPSTREAM_BASE}/api/marketplace/items/grouped/options?${qs.toString()}`;
          const res = await fetchUpstreamJson(url, {
            retries: 0,
            env,
            signal,
            circuitScope,
          });
          if (
            res.circuitOpen ||
            res.status === 403 ||
            res.status === 429 ||
            res.status === 503 ||
            !res.ok ||
            !res.parsed
          ) {
            aborted = true;
            if (rateLimitedStatus == null) rateLimitedStatus = res.status || 429;
            return [] as GroupedItem[];
          }
          const page = res.parsed.data as PagedResponse<GroupedItem>;
          return page.items ?? [];
        }),
        OPTIONS_CONCURRENCY,
        OPTIONS_GAP_MS,
      );

  if (signal?.aborted) {
    return { body: null, aborted: true, clientAborted: true, rateLimitedStatus };
  }

  const variantMap = new Map<string, SpotlightVariant>();

  for (const list of optionBatches) {
    for (const item of list) {
      const evaluation = evaluateSpotlightVariant(item.itemOption, job, slot, {
        op: statOp,
        pct: statPct,
      });
      if (!evaluation.matched) continue;

      const variantId = canonicalizeItemKey(
        item.itemMainType,
        item.itemSubType,
        item.itemCode,
        item.itemOption,
      );
      const next: SpotlightVariant = {
        variantId,
        itemCode: item.itemCode,
        mainType: item.itemMainType,
        subType: item.itemSubType,
        nameKo: item.itemName,
        jobs: item.itemRequirement?.jobs ?? [],
        minPrice: item.minPrice,
        maxPrice: item.maxPrice,
        onSaleCount: item.onSaleCount,
        hasMoreListings: false,
        extra: item.itemOption,
        grade: evaluation.grade,
        gradeLabel: evaluation.gradeLabel,
        potentials: evaluation.potentials,
        metricLabel: evaluation.metricLabel,
        metricValue: evaluation.metricValue,
        numericMetric: evaluation.numericMetric,
        matchedStat: evaluation.matchedStat,
        matchedStats: evaluation.matchedStats,
        ruleSummary: evaluation.ruleSummary,
      };

      const existing = variantMap.get(variantId);
      if (!existing || next.minPrice < existing.minPrice) {
        variantMap.set(variantId, next);
      }
    }
  }

  const variants = [...variantMap.values()].toSorted(
    (a, b) => a.minPrice - b.minPrice || b.onSaleCount - a.onSaleCount,
  );

  if (aborted && variants.length === 0) {
    return { body: null, aborted: true, clientAborted: false, rateLimitedStatus };
  }

  const body: SpotlightResponse = {
    job,
    slot,
    statOp,
    statPct,
    fetchedAt: new Date().toISOString(),
    totalMatches: variants.length,
    truncated: truncated || aborted,
    candidatesScanned: picked.length,
    variants,
  };

  return { body, aborted, clientAborted: false, rateLimitedStatus };
}

/**
 * Trigger a deduplicated background SWR refresh using an independent deadline signal
 * (never reuses request.signal) and "background" circuit scope.
 */
function scheduleBackgroundSpotlightRefresh(params: {
  job: SpotlightJobId;
  slot: SpotlightSlot;
  statOp: SpotlightStatOp;
  statPct: number;
  origin: string;
  env: PagesEnv;
  ctx: WaitUntilContext;
  cache?: Cache;
}): void {
  const { job, slot, statOp, statPct, origin, env, ctx, cache } = params;
  if (isUpstreamCircuitOpen("background")) return;

  const targetScope = buildSpotlightScopeKey(job, slot, statOp, statPct);
  const now = Date.now();
  const lockExpiry = revalidatingScopes.get(targetScope) ?? 0;
  if (now < lockExpiry) return;

  revalidatingScopes.set(targetScope, now + REVALIDATE_LOCK_MS);
  const swrStart = Date.now();
  ctx.waitUntil(
    runLiveSpotlightScan({
      job,
      slot,
      statOp,
      statPct,
      env,
      signal: AbortSignal.timeout(BACKGROUND_SCAN_DEADLINE_MS),
      circuitScope: "background",
    })
      .then(async (result) => {
        if (!result.body || result.aborted) {
          emitLog("warn", {
            event: "spotlight_swr_refresh",
            route: "market/spotlight",
            scopeKey: targetScope,
            status: result.rateLimitedStatus ?? 502,
            aborted: result.aborted,
            ms: Date.now() - swrStart,
          });
          return;
        }
        const jsonText = JSON.stringify(result.body);
        await upsertSpotlightSnapshot(env, targetScope, result.body).catch(() => {});
        if (cache) {
          const targetEdgeKey = buildEdgeCacheKey(origin, job, slot, statOp, statPct);
          await cache.put(targetEdgeKey, buildEdgePayload(jsonText)).catch(() => {});
        }
        emitLog("info", {
          event: "spotlight_swr_refresh",
          route: "market/spotlight",
          scopeKey: targetScope,
          status: 200,
          matches: result.body.totalMatches,
          ms: Date.now() - swrStart,
        });
      })
      .catch(() => {})
      .finally(() => {
        revalidatingScopes.delete(targetScope);
      }),
  );
}

export const onRequestGet: PagesFunction<PagesEnv> = async (context) => {
  const startedAt = Date.now();
  const { request, env } = context;
  const ctx: WaitUntilContext = context;
  const reqUrl = new URL(request.url);
  const rawJob = reqUrl.searchParams.get("job") ?? "warrior";
  const rawSlot = reqUrl.searchParams.get("slot") ?? "weapon";
  const rawStatOp = reqUrl.searchParams.get("statOp") ?? "gte";
  const rawStatPct = reqUrl.searchParams.get("statPct");

  if (!isSpotlightJobId(rawJob)) {
    return jsonResponse({ error: `Invalid job parameter: ${rawJob}` }, 400);
  }
  if (!isSpotlightSlot(rawSlot)) {
    return jsonResponse({ error: `Invalid slot parameter: ${rawSlot}` }, 400);
  }
  if (!isSpotlightStatOp(rawStatOp)) {
    return jsonResponse({ error: `Invalid statOp parameter: ${rawStatOp}` }, 400);
  }

  const job: SpotlightJobId = rawJob;
  const slot: SpotlightSlot = rawSlot;
  const statOp: SpotlightStatOp = rawStatOp;
  const defaultVal = defaultSpotlightThreshold(job, slot);
  const statPct = clampSpotlightThreshold(rawStatPct ?? defaultVal, job, slot);
  const scopeKey = buildSpotlightScopeKey(job, slot, statOp, statPct);
  const defaultSupersetScope = buildSpotlightScopeKey(job, slot, "gte", defaultVal);

  const cache = (caches as unknown as { default?: Cache }).default;
  const edgeCacheKey = buildEdgeCacheKey(reqUrl.origin, job, slot, statOp, statPct);

  // 1. L1 Edge Cache lookup (fast, zero DB ops)
  let staleFallback: SpotlightResponse | null = null;
  if (cache) {
    const hit = await cache.match(edgeCacheKey).catch(() => undefined);
    if (hit) {
      const hitText = await hit.text().catch(() => null);
      const parsed = parseCachedSpotlight(hitText);
      if (parsed) {
        const ts = Date.parse(parsed.fetchedAt);
        if (Number.isFinite(ts) && isFreshMs(ts)) {
          emitLog("info", {
            event: "api_spotlight",
            route: "market/spotlight",
            scopeKey,
            cache: "EDGE-HIT",
            status: 200,
            matches: parsed.totalMatches,
            ms: Date.now() - startedAt,
          });
          return new Response(hitText!, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": `public, max-age=${BROWSER_CACHE_SECONDS}`,
              "X-Proxy-Cache": "EDGE-HIT",
            },
          });
        }
        staleFallback = parsed;
      }
    }
  }

  // 2. L2 Supabase shared cache — single batch read (1 key for default, 2 keys for custom threshold)
  const keysToFetch =
    scopeKey !== defaultSupersetScope ? [scopeKey, defaultSupersetScope] : [scopeKey];
  const dbSnapshots = await getSpotlightSnapshotsBatch(env, keysToFetch);
  const exactSnap = dbSnapshots.get(scopeKey) ?? null;

  if (exactSnap) {
    const jsonText = JSON.stringify(exactSnap.payload);
    if (isFreshMs(exactSnap.fetchedAtMs)) {
      if (cache) {
        ctx.waitUntil(cache.put(edgeCacheKey, buildEdgePayload(jsonText)).catch(() => {}));
      }
      emitLog("info", {
        event: "api_spotlight",
        route: "market/spotlight",
        scopeKey,
        cache: "SUPABASE-HIT",
        status: 200,
        matches: exactSnap.payload.totalMatches,
        ms: Date.now() - startedAt,
      });
      return new Response(jsonText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${BROWSER_CACHE_SECONDS}`,
          "X-Proxy-Cache": "SUPABASE-HIT",
        },
      });
    }

    // True SWR: within 60-minute window -> return immediately & refresh in background!
    if (isWithinSwrWindowMs(exactSnap.fetchedAtMs)) {
      scheduleBackgroundSpotlightRefresh({
        job,
        slot,
        statOp,
        statPct,
        origin: reqUrl.origin,
        env,
        ctx,
        cache,
      });
      emitLog("info", {
        event: "api_spotlight",
        route: "market/spotlight",
        scopeKey,
        cache: "SUPABASE-SWR",
        status: 200,
        matches: exactSnap.payload.totalMatches,
        ms: Date.now() - startedAt,
      });
      return new Response(jsonText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Proxy-Cache": "SUPABASE-SWR",
        },
      });
    }
    staleFallback = exactSnap.payload;
  }

  // 3. TRIZ Superset in-memory filter (for BOTH weapon & armour_accessory!)
  if (scopeKey !== defaultSupersetScope) {
    const baseSnap = dbSnapshots.get(defaultSupersetScope) ?? null;
    if (baseSnap) {
      const filtered = filterSpotlightSuperset(baseSnap.payload, statOp, statPct);
      if (filtered) {
        const filteredText = JSON.stringify(filtered);
        if (isFreshMs(baseSnap.fetchedAtMs)) {
          if (cache) {
            ctx.waitUntil(cache.put(edgeCacheKey, buildEdgePayload(filteredText)).catch(() => {}));
          }
          emitLog("info", {
            event: "api_spotlight",
            route: "market/spotlight",
            scopeKey,
            cache: "SUPERSET-HIT",
            status: 200,
            matches: filtered.totalMatches,
            ms: Date.now() - startedAt,
          });
          return new Response(filteredText, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": `public, max-age=${BROWSER_CACHE_SECONDS}`,
              "X-Proxy-Cache": "SUPERSET-HIT",
            },
          });
        }
        // Superset SWR: return filtered snapshot immediately & refresh the shared base superset in background!
        if (isWithinSwrWindowMs(baseSnap.fetchedAtMs)) {
          scheduleBackgroundSpotlightRefresh({
            job,
            slot,
            statOp: "gte",
            statPct: defaultVal,
            origin: reqUrl.origin,
            env,
            ctx,
            cache,
          });
          emitLog("info", {
            event: "api_spotlight",
            route: "market/spotlight",
            scopeKey,
            cache: "SUPERSET-SWR",
            status: 200,
            matches: filtered.totalMatches,
            ms: Date.now() - startedAt,
          });
          return new Response(filteredText, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Proxy-Cache": "SUPERSET-SWR",
            },
          });
        }
        if (!staleFallback) staleFallback = filtered;
      }
    }
  }

  // 4. Cold miss (> 60m or never scanned): run foreground scan with interactive circuit scope
  const scan = await runLiveSpotlightScan({
    job,
    slot,
    statOp,
    statPct,
    env,
    signal: request.signal,
    circuitScope: "interactive",
  });

  if (scan.clientAborted) {
    return jsonResponse({ error: "Request aborted" }, 499);
  }

  if (!scan.body) {
    if (staleFallback) {
      emitLog("warn", {
        event: "api_spotlight",
        route: "market/spotlight",
        scopeKey,
        cache: "STALE-ON-ERROR",
        status: 200,
        upstreamStatus: scan.rateLimitedStatus ?? 429,
        ms: Date.now() - startedAt,
      });
      return buildStaleResponse(staleFallback);
    }
    const errStatus = scan.rateLimitedStatus === 429 ? 429 : 502;
    emitLog(errStatus >= 500 ? "error" : "warn", {
      event: "api_spotlight",
      route: "market/spotlight",
      scopeKey,
      cache: "ERROR",
      status: errStatus,
      upstreamStatus: scan.rateLimitedStatus ?? 429,
      ms: Date.now() - startedAt,
    });
    return jsonResponse(
      {
        error: "官方交易所查詢較頻繁，請稍候幾秒後點擊「重新掃描」。",
        upstreamStatus: scan.rateLimitedStatus ?? 429,
      },
      errStatus,
    );
  }

  if (scan.aborted && staleFallback && staleFallback.variants.length > scan.body.variants.length) {
    emitLog("warn", {
      event: "api_spotlight",
      route: "market/spotlight",
      scopeKey,
      cache: "STALE-ON-ERROR",
      status: 200,
      ms: Date.now() - startedAt,
    });
    return buildStaleResponse(staleFallback);
  }

  const jsonText = JSON.stringify(scan.body);
  const cacheTag = scan.aborted ? "PARTIAL" : "MISS";
  emitLog(scan.aborted ? "warn" : "info", {
    event: "api_spotlight",
    route: "market/spotlight",
    scopeKey,
    cache: cacheTag,
    status: 200,
    matches: scan.body.totalMatches,
    candidatesScanned: scan.body.candidatesScanned,
    ms: Date.now() - startedAt,
  });
  const response = new Response(jsonText, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": scan.aborted
        ? `public, max-age=${PARTIAL_EDGE_TTL_SECONDS}`
        : `public, max-age=${BROWSER_CACHE_SECONDS}`,
      "X-Proxy-Cache": cacheTag,
    },
  });

  if (!scan.aborted) {
    ctx.waitUntil(upsertSpotlightSnapshot(env, scopeKey, scan.body).catch(() => {}));
    if (cache) {
      ctx.waitUntil(cache.put(edgeCacheKey, buildEdgePayload(jsonText)).catch(() => {}));
    }
  } else if (cache) {
    ctx.waitUntil(
      cache.put(edgeCacheKey, buildEdgePayload(jsonText, PARTIAL_EDGE_TTL_SECONDS)).catch(() => {}),
    );
  }

  return response;
};
