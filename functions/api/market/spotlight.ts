import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import {
  ARMOUR_MAIN_STAT_PCT_MIN,
  SPOTLIGHT_JOBS,
  clampStatPct,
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
import { getSpotlightSnapshot, upsertSpotlightSnapshot } from "../_lib/supabaseCache.ts";
import {
  UPSTREAM_BASE,
  fetchUpstreamJson,
  jsonResponse,
  type PagesEnv,
  type WaitUntilContext,
} from "../_lib/upstream.ts";

const FRESH_TTL_SECONDS = 240; // 4 minutes fresh window
const STALE_TTL_SECONDS = 1800; // 30 minutes stale-on-error backup window
const PARTIAL_EDGE_TTL_SECONDS = 60;
const GROUPED_PAGE_SIZE = 50;
const GROUPED_GAP_MS = 180;
const OPTIONS_PAGE_SIZE = 100;
const OPTIONS_CONCURRENCY = 1;
const OPTIONS_GAP_MS = 200;

interface GroupedQuerySpec {
  itemCategory: string;
  option: string;
}

interface CandidateEntry {
  base: GroupedItem;
  options: Set<string>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    const option = job === "magician" ? "20112:1:,20301:2:3" : "20011:28:,20301:2:3";
    return [{ itemCategory: "EQUIPMENT_WEAPON", option }];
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

function buildStaleResponse(payload: SpotlightResponse): Response {
  return new Response(JSON.stringify({ ...payload, stale: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Proxy-Cache": "STALE-ON-ERROR",
    },
  });
}

export const onRequestGet: PagesFunction<PagesEnv> = async (context) => {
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
  const statPct = clampStatPct(rawStatPct ?? ARMOUR_MAIN_STAT_PCT_MIN);
  const scopeKey =
    slot === "weapon" ? `${job}:weapon` : `${job}:${slot}:${statOp}:${statPct}`;
  const defaultSupersetScope = `${job}:armour_accessory:gte:${ARMOUR_MAIN_STAT_PCT_MIN}`;

  const cache = (caches as unknown as { default?: Cache }).default;
  const cachePath =
    slot === "weapon"
      ? `/api/market/spotlight?job=${job}&slot=weapon`
      : `/api/market/spotlight?job=${job}&slot=${slot}&statOp=${statOp}&statPct=${statPct}`;
  const edgeCacheKey = new Request(new URL(cachePath, request.url).toString(), { method: "GET" });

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
          return new Response(hitText!, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": `public, max-age=${FRESH_TTL_SECONDS}`,
              "X-Proxy-Cache": "EDGE-HIT",
            },
          });
        }
        staleFallback = parsed;
      }
    }
  }

  // 2. L2 Supabase shared cache (0 KV writes; also served from Cron pre-warming!)
  const exactSnap = await getSpotlightSnapshot(env, scopeKey);
  if (exactSnap) {
    if (isFreshMs(exactSnap.fetchedAtMs)) {
      const jsonText = JSON.stringify(exactSnap.payload);
      const dbRes = new Response(jsonText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${FRESH_TTL_SECONDS}`,
          "X-Proxy-Cache": "SUPABASE-HIT",
        },
      });
      if (cache) {
        ctx.waitUntil(
          cache
            .put(
              edgeCacheKey,
              new Response(jsonText, {
                status: 200,
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": `public, max-age=${STALE_TTL_SECONDS}`,
                },
              }),
            )
            .catch(() => {}),
        );
      }
      return dbRes;
    }
    staleFallback = exactSnap.payload;
  }

  // 3. TRIZ Superset in-memory filter: if user asks for a stricter armour_accessory threshold
  //    (e.g. >= 21% or = 18%), filter the pre-warmed base superset (>= 15%) with 0 upstream calls!
  if (slot === "armour_accessory" && scopeKey !== defaultSupersetScope) {
    const baseSnap = await getSpotlightSnapshot(env, defaultSupersetScope);
    if (baseSnap) {
      const filtered = filterSpotlightSuperset(baseSnap.payload, statOp, statPct);
      if (filtered) {
        if (isFreshMs(baseSnap.fetchedAtMs)) {
          return new Response(JSON.stringify(filtered), {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": `public, max-age=${FRESH_TTL_SECONDS}`,
              "X-Proxy-Cache": "SUPERSET-HIT",
            },
          });
        }
        if (!staleFallback) staleFallback = filtered;
      }
    }
  }

  // 4. Live upstream scan (respects request.signal.aborted + grouped query pacing + Relay)
  const queries = buildGroupedQueries(job, slot, statOp, statPct);
  const candidateMap = new Map<string, CandidateEntry>();
  let rateLimitedStatus: number | null = null;

  for (let i = 0; i < queries.length; i++) {
    if (request.signal.aborted) {
      return jsonResponse({ error: "Request aborted" }, 499);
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
      signal: request.signal,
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
    if (staleFallback) {
      return buildStaleResponse(staleFallback);
    }
    return jsonResponse(
      {
        error: "官方交易所查詢較頻繁，請稍候幾秒後點擊「重新掃描」。",
        upstreamStatus: rateLimitedStatus,
      },
      rateLimitedStatus === 429 ? 429 : 502,
    );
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
          if (aborted || request.signal.aborted) return [] as GroupedItem[];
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
            signal: request.signal,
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
            return [] as GroupedItem[];
          }
          const page = res.parsed.data as PagedResponse<GroupedItem>;
          return page.items ?? [];
        }),
        OPTIONS_CONCURRENCY,
        OPTIONS_GAP_MS,
      );

  if (request.signal.aborted) {
    return jsonResponse({ error: "Request aborted" }, 499);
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
    if (staleFallback) {
      return buildStaleResponse(staleFallback);
    }
    return jsonResponse(
      {
        error: "官方交易所查詢較頻繁，請稍候幾秒後點擊「重新掃描」。",
        upstreamStatus: rateLimitedStatus ?? 429,
      },
      429,
    );
  }

  if (aborted && staleFallback && staleFallback.variants.length > variants.length) {
    return buildStaleResponse(staleFallback);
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

  const jsonText = JSON.stringify(body);
  const response = new Response(jsonText, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": aborted
        ? `public, max-age=${PARTIAL_EDGE_TTL_SECONDS}`
        : `public, max-age=${FRESH_TTL_SECONDS}`,
      "X-Proxy-Cache": aborted ? "PARTIAL" : "MISS",
    },
  });

  if (!aborted) {
    ctx.waitUntil(upsertSpotlightSnapshot(env, scopeKey, body).catch(() => {}));
    if (cache) {
      ctx.waitUntil(
        cache
          .put(
            edgeCacheKey,
            new Response(jsonText, {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": `public, max-age=${STALE_TTL_SECONDS}`,
              },
            }),
          )
          .catch(() => {}),
      );
    }
  } else if (cache) {
    ctx.waitUntil(cache.put(edgeCacheKey, response.clone()).catch(() => {}));
  }

  return response;
};
