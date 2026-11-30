import { evaluatePriceAlertDecision } from "../../shared/discord.ts";
import {
  buildDealTooltipPayload,
  buildSpotlightDiscordEmbeds,
  classifyDiscordError,
  compactKoKey,
  pickNextScanTarget,
  resolveJobWebhookTarget,
  selectDealsToPush,
  type DiscordPushHistoryEntry,
} from "../../shared/discordPush.ts";
import { buildSignedTooltipUrl } from "../../shared/tooltipCard.ts";
import {
  buildItemOptionExtraParams,
  matchesTargetExtra,
  normalizeExtra,
} from "../../shared/extraKeys.ts";
import { canonicalizeItemKey, floor5MinBucket } from "../../shared/itemKey.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  buildSpotlightGroupedQueries,
  buildSpotlightScopeKey,
  defaultSpotlightThreshold,
  evaluateSpotlightVariant,
  filterSpotlightSuperset,
  isCoveredByDefaultSuperset,
  matchesJobRequirement,
  type SpotlightJobId,
  type SpotlightResponse,
  type SpotlightSlot,
  type SpotlightStatOp,
  type SpotlightVariant,
} from "../../shared/spotlight.ts";
import type {
  GroupedItem,
  MarketStatus,
  NameLocaleDictionary,
  PagedResponse,
  SellerListing,
  UpstreamEnvelope,
  WatchlistItem,
} from "../../shared/types.ts";

export interface CronEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  UPSTREAM_RELAY_URL?: string;
  UPSTREAM_RELAY_SECRET?: string;
  /** Optional public URL of the PUMS web app (e.g. https://pums.pages.dev) for Discord Embed links/icons */
  PUBLIC_APP_URL?: string;
}

interface DiscordPushConfigRow {
  id: string;
  enabled: boolean;
  cooldown_minutes: number;
  top_n: number;
}

interface DiscordJobRuleRow {
  job_id: SpotlightJobId;
  enabled: boolean;
  webhook_url: string | null;
  push_weapon: boolean;
  weapon_op: SpotlightStatOp;
  weapon_threshold: number;
  weapon_max_price: number | null;
  push_armour: boolean;
  armour_op: SpotlightStatOp;
  armour_threshold: number;
  armour_max_price: number | null;
  last_weapon_scanned_at: string | null;
  last_armour_scanned_at: string | null;
}

interface DiscordPushHistoryRow {
  variant_id: string;
  last_pushed_price: number;
  last_pushed_at: string;
}

interface BenchmarkCacheRow {
  canonical_key: string;
  avg_price_30d: number | null;
}

const UPSTREAM_HOST = "https://rebirth-maple.com";
const UPSTREAM_BASE = `${UPSTREAM_HOST}/api/marketplace`;
const UPSTREAM_UA = "PUMS-Market-Companion/1.0";
const MAX_WATCHLIST_ITEMS_DEFAULT = 20;
const MAX_WATCHLIST_ITEMS_WITH_PUSH = 10;
const SUBREQUEST_HARD_CAP = 44;
const REQUEST_SPACING_MS = 400;
const LOCALE_CACHE_TTL_MS = 6 * 3600 * 1000;

const SPOTLIGHT_PRESETS: ReadonlyArray<{ job: SpotlightJobId; slot: SpotlightSlot }> =
  SPOTLIGHT_JOB_ORDER.flatMap((job) => [
    { job, slot: "weapon" as const },
    { job, slot: "armour_accessory" as const },
  ]);

let cachedLocaleMap: Map<string, string> | null = null;
let cachedLocaleFetchedAt = 0;

export function resetLocaleCacheForTests(): void {
  cachedLocaleMap = null;
  cachedLocaleFetchedAt = 0;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class SubrequestBudget {
  used = 0;
  readonly limit: number;
  constructor(limit = SUBREQUEST_HARD_CAP) {
    this.limit = limit;
  }
  remaining(): number {
    return Math.max(0, this.limit - this.used);
  }
  consume(count = 1): void {
    this.used += count;
  }
  canSpend(count = 1): boolean {
    return this.used + count <= this.limit;
  }
}

function isRelayFallbackStatus(status: number): boolean {
  return (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 521 ||
    status === 522 ||
    status === 524 ||
    status === 530
  );
}

function supabaseHeaders(env: CronEnv): Record<string, string> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY.trim();
  return {
    apikey: key,
    ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }),
    "Content-Type": "application/json",
  };
}

function escapePostgrestInToken(val: string): string {
  return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function fetchJson<T>(
  url: string,
  budget: SubrequestBudget,
  init?: RequestInit,
  env?: CronEnv,
): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
}> {
  if (!budget.canSpend(1)) {
    return { ok: false, status: 0, data: null };
  }

  const relayBase = env?.UPSTREAM_RELAY_URL?.trim().replace(/\/+$/, "");
  if (relayBase && url.startsWith(UPSTREAM_HOST)) {
    const relayUrl = `${relayBase}${url.slice(UPSTREAM_HOST.length)}`;
    const relayHeaders = new Headers(init?.headers);
    const secret = env?.UPSTREAM_RELAY_SECRET?.trim();
    if (secret) relayHeaders.set("X-Relay-Secret", secret);
    try {
      budget.consume(1);
      const rRes = await fetch(relayUrl, {
        ...init,
        headers: relayHeaders,
        signal: init?.signal ?? AbortSignal.timeout(8000),
      });
      if (rRes.ok) {
        return { ok: true, status: rRes.status, data: (await rRes.json()) as T };
      }
      if (!isRelayFallbackStatus(rRes.status)) {
        return { ok: false, status: rRes.status, data: null };
      }
    } catch {
      // Relay unreachable — fall back to direct upstream
    }
    if (!budget.canSpend(1)) {
      return { ok: false, status: 0, data: null };
    }
  }

  let res: Response;
  try {
    budget.consume(1);
    res = await fetch(url, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, status: 0, data: null };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, data: null };
  }
  try {
    return { ok: true, status: res.status, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: res.status, data: null };
  }
}

async function loadZhTwLocaleMap(
  env: CronEnv,
  budget: SubrequestBudget,
  nowMs: number,
): Promise<Map<string, string>> {
  if (cachedLocaleMap && nowMs - cachedLocaleFetchedAt < LOCALE_CACHE_TTL_MS) {
    return cachedLocaleMap;
  }
  if (!budget.canSpend(1)) {
    return cachedLocaleMap ?? new Map();
  }

  const publicBase = env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  const targetUrl = publicBase
    ? `${publicBase}/api/dict/name-locale`
    : `${UPSTREAM_HOST}/gameinfo/name-locale.json`;

  const res = await fetchJson<NameLocaleDictionary>(
    targetUrl,
    budget,
    { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
    publicBase ? undefined : env,
  );
  if (res.ok && res.data && typeof res.data === "object") {
    const map = new Map<string, string>();
    for (const entry of Object.values(res.data)) {
      if (entry?.ko && entry?.zhTw) {
        map.set(compactKoKey(entry.ko), entry.zhTw);
      }
    }
    cachedLocaleMap = map;
    cachedLocaleFetchedAt = nowMs;
    return map;
  }
  return cachedLocaleMap ?? new Map();
}

async function postToDiscordWebhook(
  webhookUrl: string,
  payload: Record<string, unknown>,
  budget: SubrequestBudget,
): Promise<{ ok: boolean; status: number; bodyText: string }> {
  if (!budget.canSpend(1)) {
    return { ok: false, status: 0, bodyText: "budget_exhausted" };
  }

  const sendOnce = async () => {
    budget.consume(1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      return await fetch(webhookUrl, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": UPSTREAM_UA,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let res = await sendOnce();
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, bodyText: "redirect_blocked" };
    }
    if (res.status === 429 && budget.canSpend(1)) {
      const retryAfterSec = Number(res.headers.get("Retry-After") ?? "0");
      if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 2) {
        await res.body?.cancel().catch(() => {});
        await sleep(Math.ceil(retryAfterSec * 1000));
        res = await sendOnce();
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => {});
          return { ok: false, status: res.status, bodyText: "redirect_blocked" };
        }
      }
    }
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: true, status: res.status, bodyText: "" };
    }
    const bodyText = await res.text().catch(() => "");
    return { ok: false, status: res.status, bodyText };
  } catch {
    return { ok: false, status: 0, bodyText: "network_error" };
  }
}

async function scanSpotlightVariants(params: {
  env: CronEnv;
  budget: SubrequestBudget;
  job: SpotlightJobId;
  slot: SpotlightSlot;
  statOp: SpotlightStatOp;
  statPct: number;
  reservedAfterScan: number;
  now: Date;
  requestSpacingMs?: number;
}): Promise<{
  ok: true;
  response: SpotlightResponse;
  scopeKey: string;
} | { ok: false; skipped: string; scopeKey: string }> {
  const {
    env,
    budget,
    job,
    slot,
    statOp,
    statPct,
    reservedAfterScan,
    now,
    requestSpacingMs = REQUEST_SPACING_MS,
  } = params;
  const scopeKey = buildSpotlightScopeKey(job, slot, statOp, statPct);
  const queries = buildSpotlightGroupedQueries(job, slot, statOp, statPct);
  if (queries.length === 0) {
    return { ok: false, skipped: "empty_query_spec", scopeKey };
  }

  const candidateMap = new Map<string, { base: GroupedItem; options: Set<string> }>();
  let groupedSucceeded = 0;

  for (let i = 0; i < queries.length; i++) {
    if (!budget.canSpend(1 + reservedAfterScan)) {
      return { ok: false, skipped: "budget_exhausted_grouped", scopeKey };
    }
    if (i > 0 && requestSpacingMs > 0) await sleep(requestSpacingMs);
    const spec = queries[i];
    const qs = new URLSearchParams({
      itemCategory: spec.itemCategory,
      option: spec.option,
      sort: "PRICE_ASC",
      size: "50",
    });
    const res = await fetchJson<UpstreamEnvelope<PagedResponse<GroupedItem>>>(
      `${UPSTREAM_BASE}/items/grouped?${qs.toString()}`,
      budget,
      { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
      env,
    );
    if (res.status === 403 || res.status === 429 || res.status === 503) {
      return { ok: false, skipped: `rate_limited_${res.status}`, scopeKey };
    }
    if (!res.ok || res.data?.code !== "SUCCESS") continue;
    groupedSucceeded += 1;
    for (const item of res.data.data.items ?? []) {
      if (!matchesJobRequirement(item.itemRequirement?.jobs, job, slot, item.itemSubType)) continue;
      const baseKey = `${item.itemMainType}:${item.itemSubType ?? ""}:${item.itemCode}`;
      const existing = candidateMap.get(baseKey);
      if (!existing) {
        candidateMap.set(baseKey, { base: item, options: new Set([spec.option]) });
      } else {
        existing.options.add(spec.option);
        if (item.minPrice < existing.base.minPrice) existing.base = item;
      }
    }
  }

  if (groupedSucceeded === 0) {
    return { ok: false, skipped: "grouped_all_failed", scopeKey };
  }

  const sortedCandidates = [...candidateMap.values()].sort(
    (a, b) => a.base.minPrice - b.base.minPrice,
  );
  const defaultMax = job === "magician" && slot === "weapon" ? 12 : 10;
  const maxCandidates = Math.min(
    defaultMax,
    Math.max(0, budget.remaining() - reservedAfterScan),
  );
  const picked = sortedCandidates.slice(0, maxCandidates);
  const variantMap = new Map<string, SpotlightVariant>();
  let transientFailures = 0;

  for (let i = 0; i < picked.length; i++) {
    if (requestSpacingMs > 0) await sleep(requestSpacingMs);
    const entry = picked[i];
    const qs = new URLSearchParams({
      itemCode: entry.base.itemCode,
      itemMainType: entry.base.itemMainType,
      sort: "PRICE_ASC",
      size: "100",
    });
    if (entry.base.itemSubType) qs.set("itemSubType", entry.base.itemSubType);
    if (entry.options.size === 1) qs.set("option", [...entry.options][0]);

    const res = await fetchJson<UpstreamEnvelope<PagedResponse<GroupedItem>>>(
      `${UPSTREAM_BASE}/items/grouped/options?${qs.toString()}`,
      budget,
      { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
      env,
    );
    if (res.status === 403 || res.status === 429 || res.status === 503) {
      return { ok: false, skipped: `options_rate_limited_${res.status}`, scopeKey };
    }
    if (!res.ok || res.data?.code !== "SUCCESS") {
      transientFailures += 1;
      if (transientFailures > 1) {
        return { ok: false, skipped: `options_aborted_${res.status}`, scopeKey };
      }
      continue;
    }

    for (const item of res.data.data.items ?? []) {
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

  const variants = [...variantMap.values()].sort(
    (a, b) => a.minPrice - b.minPrice || b.onSaleCount - a.onSaleCount,
  );
  const fetchedAt = now.toISOString();
  return {
    ok: true,
    scopeKey,
    response: {
      job,
      slot,
      statOp,
      statPct,
      fetchedAt,
      totalMatches: variants.length,
      truncated: sortedCandidates.length > picked.length,
      candidatesScanned: picked.length,
      variants,
    },
  };
}

export type DiscordPushReason =
  | "pushed"
  | "no_matching_variants"
  | "all_deduped_or_filtered"
  | "global_disabled"
  | "no_eligible_job"
  | "config_read_error"
  | "rules_read_error"
  | "history_read_error"
  | "invalid_webhook"
  | "discord_error"
  | "scan_skipped"
  | "watchlist_rate_limited"
  | "budget_exhausted";

export interface DiscordPushedItemSummary {
  name: string;
  price: number;
  reason: "new" | "price_drop" | "cooldown_elapsed";
}

export interface DiscordPushDiagnostic {
  reason: DiscordPushReason;
  jobId?: SpotlightJobId;
  slot?: SpotlightSlot;
  candidates?: number;
  error?: string;
  pushedItems?: DiscordPushedItemSummary[];
}

export interface CronSyncSummary {
  skippedReason?: string;
  attempted: number;
  written: number;
  pruned: boolean;
  watchlistAlertsDelivered?: number;
  spotlightDealsPushed?: number;
  subrequestsUsed?: number;
  spotlight?: { scopeKey: string; matches: number; skipped?: string };
  discordPush?: DiscordPushDiagnostic;
}

export interface RunWatchlistSyncOptions {
  requestSpacingMs?: number;
  runWatchlist?: boolean;
}

export async function runWatchlistSync(
  env: CronEnv,
  now = new Date(),
  options: RunWatchlistSyncOptions = {},
): Promise<CronSyncSummary> {
  const requestSpacingMs = options.requestSpacingMs ?? REQUEST_SPACING_MS;
  const shouldRunWatchlist = options.runWatchlist ?? now.getUTCMinutes() % 6 === 0;
  const supabaseUrl = env.SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }

  const baseDb = supabaseUrl.replace(/\/+$/, "");
  const dbHeaders = supabaseHeaders(env);
  const budget = new SubrequestBudget(SUBREQUEST_HARD_CAP);
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  // Daily retention cleanup once at 00:00–00:04 UTC via consolidated RPC (1 subrequest instead of 5)
  let pruned = false;
  if (now.getUTCHours() === 0 && now.getUTCMinutes() < 5) {
    budget.consume(1);
    const pruneRes = await fetch(`${baseDb}/rest/v1/rpc/prune_old_records`, {
      method: "POST",
      headers: dbHeaders,
      body: "{}",
    });
    if (pruneRes.ok) pruned = true;
  }

  // 1. Check upstream market maintenance status
  const statusRes = await fetchJson<UpstreamEnvelope<MarketStatus>>(
    `${UPSTREAM_BASE}/status`,
    budget,
    { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
    env,
  );
  if (!statusRes.ok || statusRes.data?.code !== "SUCCESS") {
    return {
      skippedReason: `status_error_${statusRes.status}`,
      attempted: 0,
      written: 0,
      pruned,
      subrequestsUsed: budget.used,
    };
  }
  if (statusRes.data.data.closed) {
    return {
      skippedReason: "market_closed",
      attempted: 0,
      written: 0,
      pruned,
      subrequestsUsed: budget.used,
    };
  }

  // 2. Read Discord Spotlight push config & job rules (2 subrequests)
  const [pushCfgRes, pushRulesRes] = await Promise.all([
    fetchJson<DiscordPushConfigRow[]>(
      `${baseDb}/rest/v1/discord_push_config?select=*&id=eq.default&limit=1`,
      budget,
      { headers: dbHeaders },
    ),
    fetchJson<DiscordJobRuleRow[]>(
      `${baseDb}/rest/v1/discord_job_rules?select=*`,
      budget,
      { headers: dbHeaders },
    ),
  ]);
  const pushCfg = pushCfgRes.ok ? (pushCfgRes.data?.[0] ?? null) : null;
  const pushRules = pushRulesRes.ok ? (pushRulesRes.data ?? []) : [];

  const nextPushTarget = pushCfg?.enabled
    ? pickNextScanTarget(
        pushRules.map((r) => ({
          jobId: r.job_id,
          enabled: r.enabled,
          hasWebhook: Boolean(r.webhook_url?.trim()),
          pushWeapon: r.push_weapon,
          pushArmour: r.push_armour,
          lastWeaponScannedAt: r.last_weapon_scanned_at,
          lastArmourScannedAt: r.last_armour_scanned_at,
        })),
      )
    : null;

  let discordPush: DiscordPushDiagnostic | undefined = !pushCfgRes.ok
    ? { reason: "config_read_error", error: `http_${pushCfgRes.status}` }
    : !pushRulesRes.ok
      ? { reason: "rules_read_error", error: `http_${pushRulesRes.status}` }
      : !pushCfg?.enabled
        ? { reason: "global_disabled" }
        : !nextPushTarget
          ? { reason: "no_eligible_job" }
          : undefined;

  // Cap watchlist items per run to 10 when Spotlight push is active so Spotlight is never starved
  const watchlistLimit = nextPushTarget
    ? MAX_WATCHLIST_ITEMS_WITH_PUSH
    : MAX_WATCHLIST_ITEMS_DEFAULT;

  // 3. Bulk read oldest-synced active watchlist items (gated to every ~6 min when cron runs at */2)
  let items: WatchlistItem[] = [];
  if (shouldRunWatchlist) {
    const wlRes = await fetchJson<WatchlistItem[]>(
      `${baseDb}/rest/v1/watchlist_items?select=*&is_active=eq.true&order=last_synced_at.asc.nullsfirst&limit=${watchlistLimit}`,
      budget,
      { headers: dbHeaders },
    );
    if (!wlRes.ok) {
      return {
        skippedReason: `watchlist_read_error_${wlRes.status}`,
        attempted: 0,
        written: 0,
        pruned,
        subrequestsUsed: budget.used,
      };
    }
    items = wlRes.data ?? [];
  }
  const bucketTs = floor5MinBucket(now);
  const snapshotsToInsert: Record<string, unknown>[] = [];
  const syncedIds: string[] = [];
  const rearmIds: string[] = [];
  let hitRateLimit = false;

  // 4. Poll /itemOption (PRICE_ASC) for each watchlist item
  for (let idx = 0; idx < items.length; idx++) {
    if (!budget.canSpend(4)) break;
    const item = items[idx];
    if (idx > 0 && requestSpacingMs > 0) await sleep(requestSpacingMs);

    const qs = new URLSearchParams({
      itemCode: item.item_code,
      itemMainType: item.item_main_type,
      status: "LISTED",
      sort: "PRICE_ASC",
      size: "20",
    });
    if (item.item_sub_type) {
      qs.set("itemSubType", item.item_sub_type);
    }

    const normTarget = normalizeExtra(item.extra_filter);
    for (const [k, v] of Object.entries(buildItemOptionExtraParams(normTarget))) {
      qs.set(k, v);
    }

    const listRes = await fetchJson<UpstreamEnvelope<PagedResponse<SellerListing>>>(
      `${UPSTREAM_BASE}/items/itemOption?${qs.toString()}`,
      budget,
      { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
      env,
    );

    if (listRes.status === 403 || listRes.status === 429 || listRes.status === 503) {
      console.warn(`[cron] Stopping watchlist early on upstream status ${listRes.status}`);
      hitRateLimit = true;
      break;
    }
    if (!listRes.ok || listRes.data?.code !== "SUCCESS") {
      if (listRes.status >= 200 && listRes.status < 500) {
        syncedIds.push(item.id);
      }
      continue;
    }

    const rawListings = listRes.data.data.items ?? [];
    const filtered = rawListings
      .filter((l) => matchesTargetExtra(l.extra, normTarget))
      .sort((a, b) => a.price - b.price);

    const lowest = filtered[0] ?? null;
    const maxPrice =
      filtered.length > 0 ? Math.max(...filtered.map((l) => l.price)) : null;
    const hasMore = Boolean(listRes.data.data.hasNext);

    snapshotsToInsert.push({
      item_key: item.item_key,
      bucket_ts: bucketTs,
      on_sale_count: filtered.length,
      has_more_listings: hasMore,
      min_price: lowest ? lowest.price : null,
      max_price: maxPrice,
      lowest_listing: lowest
        ? {
            price: lowest.price,
            quantity: lowest.quantity,
            expiresDate: lowest.expiresDate,
            extra: lowest.extra,
          }
        : null,
      captured_at: nowIso,
    });

    syncedIds.push(item.id);
    const decision = evaluatePriceAlertDecision({
      minPrice: lowest ? lowest.price : null,
      targetPrice: item.target_price,
      lastAlertedAt: item.last_alerted_at ?? null,
      lastAlertedPrice: item.last_alerted_price ?? null,
      nowMs,
    });
    if (decision === "rearm") {
      rearmIds.push(item.id);
    }
  }

  // 5. Bulk insert watchlist snapshots & update sync/rearm timestamps
  if (snapshotsToInsert.length > 0 && budget.canSpend(1)) {
    budget.consume(1);
    const insertRes = await fetch(
      `${baseDb}/rest/v1/price_snapshots?on_conflict=item_key,bucket_ts`,
      {
        method: "POST",
        headers: { ...dbHeaders, Prefer: "resolution=ignore-duplicates" },
        body: JSON.stringify(snapshotsToInsert),
      },
    );
    if (!insertRes.ok) {
      throw new Error(`Supabase snapshot POST failed (${insertRes.status}): ${await insertRes.text()}`);
    }
  }

  if (syncedIds.length > 0 && budget.canSpend(1)) {
    budget.consume(1);
    await fetch(`${baseDb}/rest/v1/watchlist_items?id=in.(${syncedIds.join(",")})`, {
      method: "PATCH",
      headers: dbHeaders,
      body: JSON.stringify({ last_synced_at: nowIso }),
    }).catch(() => {});
  }
  if (rearmIds.length > 0 && budget.canSpend(1)) {
    budget.consume(1);
    await fetch(`${baseDb}/rest/v1/watchlist_items?id=in.(${rearmIds.join(",")})`, {
      method: "PATCH",
      headers: dbHeaders,
      body: JSON.stringify({ last_alerted_price: null }),
    }).catch(() => {});
  }

  // 6. Run Spotlight Deal Push (if enabled) or fallback 10-preset cache prewarm
  const watchlistAlertsDelivered = 0;
  let spotlight: { scopeKey: string; matches: number; skipped?: string } | undefined;
  let spotlightDealsPushed = 0;

  if (hitRateLimit || !budget.canSpend(8)) {
    discordPush = {
      reason: hitRateLimit ? "watchlist_rate_limited" : "budget_exhausted",
      ...(nextPushTarget ? { jobId: nextPushTarget.jobId, slot: nextPushTarget.slot } : {}),
    };
  } else if (nextPushTarget && pushCfg) {
    const rule = pushRules.find((r) => r.job_id === nextPushTarget.jobId)!;
    const isWeapon = nextPushTarget.slot === "weapon";
    const ruleOp = isWeapon ? rule.weapon_op : rule.armour_op;
    const ruleThreshold = isWeapon ? rule.weapon_threshold : rule.armour_threshold;
    const ruleMaxPrice = isWeapon ? rule.weapon_max_price : rule.armour_max_price;

    // Scan default superset when rule is covered so web UI cache stays warm in the same scan
    const useSuperset = isCoveredByDefaultSuperset(
      nextPushTarget.jobId,
      nextPushTarget.slot,
      ruleOp,
      ruleThreshold,
    );
    const scanOp: SpotlightStatOp = useSuperset ? "gte" : ruleOp;
    const scanPct = useSuperset
      ? defaultSpotlightThreshold(nextPushTarget.jobId, nextPushTarget.slot)
      : ruleThreshold;

    // Reserve 8 subrequests: snapshot upsert + history read + benchmark read + locale + Discord POST (incl. 429 retry) + history upsert + rule PATCH
    const scanRes = await scanSpotlightVariants({
      env,
      budget,
      job: nextPushTarget.jobId,
      slot: nextPushTarget.slot,
      statOp: scanOp,
      statPct: scanPct,
      reservedAfterScan: 8,
      now,
      requestSpacingMs,
    });

    if (!scanRes.ok) {
      spotlight = { scopeKey: scanRes.scopeKey, matches: 0, skipped: scanRes.skipped };
      discordPush = {
        reason: "scan_skipped",
        jobId: nextPushTarget.jobId,
        slot: nextPushTarget.slot,
        error: scanRes.skipped,
      };
    } else {
      // Persist spotlight_snapshots cache for Web UI
      if (budget.canSpend(1)) {
        budget.consume(1);
        await fetch(`${baseDb}/rest/v1/spotlight_snapshots?on_conflict=scope_key`, {
          method: "POST",
          headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({
            scope_key: scanRes.scopeKey,
            payload: scanRes.response,
            fetched_at: scanRes.response.fetchedAt,
          }),
        }).catch(() => {});
      }

      const effectiveResponse =
        (useSuperset
          ? filterSpotlightSuperset(scanRes.response, ruleOp, ruleThreshold)
          : scanRes.response) ?? scanRes.response;

      // Read dedupe history for this (job, slot)
      const histRes = await fetchJson<DiscordPushHistoryRow[]>(
        `${baseDb}/rest/v1/discord_push_history?select=variant_id,last_pushed_price,last_pushed_at&job_id=eq.${encodeURIComponent(nextPushTarget.jobId)}&slot=eq.${encodeURIComponent(nextPushTarget.slot)}`,
        budget,
        { headers: dbHeaders },
      );

      if (!histRes.ok) {
        discordPush = {
          reason: "history_read_error",
          jobId: nextPushTarget.jobId,
          slot: nextPushTarget.slot,
          error: `http_${histRes.status}`,
        };
      } else {
        const historyMap = new Map<string, DiscordPushHistoryEntry>();
        for (const h of histRes.data ?? []) {
          historyMap.set(h.variant_id, {
            variantId: h.variant_id,
            lastPushedPrice: h.last_pushed_price,
            lastPushedAt: h.last_pushed_at,
          });
        }

        const deals = selectDealsToPush({
          variants: effectiveResponse.variants,
          historyByVariantId: historyMap,
          maxPrice: ruleMaxPrice,
          topN: pushCfg.top_n,
          cooldownMinutes: pushCfg.cooldown_minutes,
          nowMs,
        });

        let jobErrorPatch: string | null | undefined = undefined;
        let disableJob = false;

        if (effectiveResponse.variants.length === 0) {
          discordPush = {
            reason: "no_matching_variants",
            jobId: nextPushTarget.jobId,
            slot: nextPushTarget.slot,
            candidates: 0,
          };
        } else if (deals.length === 0) {
          discordPush = {
            reason: "all_deduped_or_filtered",
            jobId: nextPushTarget.jobId,
            slot: nextPushTarget.slot,
            candidates: 0,
          };
        } else {
          const targetUrl = resolveJobWebhookTarget(rule.webhook_url);

          if (!targetUrl) {
            jobErrorPatch = "webhook_invalid";
            discordPush = {
              reason: "invalid_webhook",
              jobId: nextPushTarget.jobId,
              slot: nextPushTarget.slot,
              candidates: deals.length,
              error: "webhook_invalid",
            };
          } else {
            // Fetch 30d avg benchmarks for the <=5 selected deals
            const avgMap = new Map<string, number | null>();
            const inKeys = deals.map((d) => escapePostgrestInToken(d.variant.variantId)).join(",");
            const benchRes = await fetchJson<BenchmarkCacheRow[]>(
              `${baseDb}/rest/v1/benchmark_cache?select=canonical_key,avg_price_30d&canonical_key=in.(${encodeURIComponent(inKeys)})`,
              budget,
              { headers: dbHeaders },
            );
            for (const b of benchRes.data ?? []) {
              avgMap.set(b.canonical_key, b.avg_price_30d);
            }

            // Resolve zh-TW names (cached 6h in isolate)
            const localeMap = await loadZhTwLocaleMap(env, budget, nowMs);
            const resolveZhTwName = (ko: string) => localeMap.get(compactKoKey(ko)) ?? ko;

            // Sign lazy MapleStory tooltip PNG URLs when PUBLIC_APP_URL is configured
            const publicAppUrl = env.PUBLIC_APP_URL?.trim();
            const tooltipUrlsByVariantId = new Map<string, string>();
            if (publicAppUrl) {
              for (const deal of deals) {
                const payload = buildDealTooltipPayload({
                  deal,
                  slot: nextPushTarget.slot,
                  resolveZhTwName,
                  avgPrice: avgMap.get(deal.variant.variantId),
                });
                const signedUrl = await buildSignedTooltipUrl(publicAppUrl, payload, serviceKey);
                tooltipUrlsByVariantId.set(deal.variant.variantId, signedUrl);
              }
            }

            const embeds = buildSpotlightDiscordEmbeds({
              jobId: nextPushTarget.jobId,
              slot: nextPushTarget.slot,
              op: ruleOp,
              threshold: ruleThreshold,
              deals,
              resolveZhTwName,
              avgPriceByVariantId: avgMap,
              publicAppUrl,
              tooltipUrlsByVariantId:
                tooltipUrlsByVariantId.size > 0 ? tooltipUrlsByVariantId : undefined,
              nowIso,
            });

            const postRes = await postToDiscordWebhook(
              targetUrl,
              {
                username: `PUMS ${SPOTLIGHT_JOBS[nextPushTarget.jobId].labelZh}撿便宜快報`,
                embeds,
              },
              budget,
            );

            if (postRes.ok) {
              spotlightDealsPushed = deals.length;
              jobErrorPatch = null;
              discordPush = {
                reason: "pushed",
                jobId: nextPushTarget.jobId,
                slot: nextPushTarget.slot,
                candidates: deals.length,
                pushedItems: deals.map((d) => ({
                  name: resolveZhTwName(d.variant.nameKo),
                  price: d.variant.minPrice,
                  reason: d.reason,
                })),
              };
              if (budget.canSpend(1)) {
                budget.consume(1);
                await fetch(
                  `${baseDb}/rest/v1/discord_push_history?on_conflict=job_id,slot,variant_id`,
                  {
                    method: "POST",
                    headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
                    body: JSON.stringify(
                      deals.map((d) => ({
                        job_id: nextPushTarget.jobId,
                        slot: nextPushTarget.slot,
                        variant_id: d.variant.variantId,
                        last_pushed_price: d.variant.minPrice,
                        last_pushed_at: nowIso,
                      })),
                    ),
                  },
                )
                  .then((res) => {
                    if (!res.ok) {
                      console.warn(`[cron] discord_push_history POST failed: ${res.status}`);
                    }
                  })
                  .catch((err) => {
                    console.warn(
                      `[cron] discord_push_history POST error: ${err instanceof Error ? err.message : String(err)}`,
                    );
                  });
              }
            } else {
              const classified = classifyDiscordError(postRes.status, postRes.bodyText);
              jobErrorPatch = classified.codeKey;
              disableJob = classified.disableJob;
              discordPush = {
                reason: "discord_error",
                jobId: nextPushTarget.jobId,
                slot: nextPushTarget.slot,
                candidates: deals.length,
                error: classified.codeKey,
              };
            }
          }
        }

        // Advance rotation timestamp (and persist error/disable status if any)
        if (budget.canSpend(1)) {
          budget.consume(1);
          const rulePatch: Record<string, unknown> = isWeapon
            ? { last_weapon_scanned_at: nowIso }
            : { last_armour_scanned_at: nowIso };
          if (jobErrorPatch !== undefined) rulePatch.last_error = jobErrorPatch;
          if (disableJob) rulePatch.enabled = false;
          await fetch(
            `${baseDb}/rest/v1/discord_job_rules?job_id=eq.${encodeURIComponent(nextPushTarget.jobId)}`,
            {
              method: "PATCH",
              headers: dbHeaders,
              body: JSON.stringify(rulePatch),
            },
          )
            .then((res) => {
              if (!res.ok) {
                console.warn(`[cron] discord_job_rules PATCH failed: ${res.status}`);
              }
            })
            .catch((err) => {
              console.warn(
                `[cron] discord_job_rules PATCH error: ${err instanceof Error ? err.message : String(err)}`,
              );
            });
        }
      }

      spotlight = {
        scopeKey: scanRes.scopeKey,
        matches: effectiveResponse.totalMatches,
      };
    }
  } else {
    // Fallback: rotate 10 default Spotlight presets to keep Web UI warm when Discord push is off
    const slotIdx = Math.floor(nowMs / 300_000) % SPOTLIGHT_PRESETS.length;
    const { job, slot } = SPOTLIGHT_PRESETS[slotIdx];
    const scanRes = await scanSpotlightVariants({
      env,
      budget,
      job,
      slot,
      statOp: "gte",
      statPct: defaultSpotlightThreshold(job, slot),
      reservedAfterScan: 1,
      now,
      requestSpacingMs,
    });
    if (!scanRes.ok) {
      spotlight = { scopeKey: scanRes.scopeKey, matches: 0, skipped: scanRes.skipped };
    } else {
      if (budget.canSpend(1)) {
        budget.consume(1);
        await fetch(`${baseDb}/rest/v1/spotlight_snapshots?on_conflict=scope_key`, {
          method: "POST",
          headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({
            scope_key: scanRes.scopeKey,
            payload: scanRes.response,
            fetched_at: scanRes.response.fetchedAt,
          }),
        }).catch(() => {});
      }
      spotlight = { scopeKey: scanRes.scopeKey, matches: scanRes.response.totalMatches };
    }
  }

  return {
    attempted: items.length,
    written: snapshotsToInsert.length,
    pruned,
    watchlistAlertsDelivered,
    spotlightDealsPushed,
    subrequestsUsed: budget.used,
    spotlight,
    discordPush,
  };
}

const WARN_PUSH_REASONS = new Set<DiscordPushReason>([
  "config_read_error",
  "rules_read_error",
  "history_read_error",
  "discord_error",
  "invalid_webhook",
  "watchlist_rate_limited",
  "budget_exhausted",
]);

export function resolveCronLogLevel(summary: CronSyncSummary): "info" | "warn" {
  if (
    summary.skippedReason ||
    summary.spotlight?.skipped ||
    (summary.discordPush && WARN_PUSH_REASONS.has(summary.discordPush.reason))
  ) {
    return "warn";
  }
  return "info";
}

function classifySupabaseKeyKind(key: string): "sb_secret" | "sb_publishable" | "jwt" | "other" {
  if (key.startsWith("sb_secret_")) return "sb_secret";
  if (key.startsWith("sb_publishable_")) return "sb_publishable";
  if (key.startsWith("eyJ")) return "jwt";
  return "other";
}

async function persistCronLog(
  env: CronEnv,
  level: "info" | "warn" | "error",
  event: string,
  ms: number,
  detail: Record<string, unknown>,
): Promise<void> {
  const baseDb = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseDb || !key) return;
  try {
    const res = await fetch(`${baseDb}/rest/v1/api_logs`, {
      method: "POST",
      headers: { ...supabaseHeaders(env), Prefer: "return=minimal" },
      body: JSON.stringify([
        {
          ts: new Date().toISOString(),
          source: "cron",
          level,
          event,
          route: "cron/scheduled",
          status: level === "error" ? 500 : 200,
          ms: Math.max(0, Math.trunc(ms)),
          detail,
        },
      ]),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      const errBody = (await res.text().catch(() => "")).slice(0, 200);
      let dbHost = "invalid_url";
      try {
        dbHost = new URL(baseDb).hostname;
      } catch {
        // ignore invalid URL
      }
      console.warn(
        `[cron] persistCronLog failed: status=${res.status} host=${dbHost} keyKind=${classifySupabaseKeyKind(key)} body=${errBody}`,
      );
    }
  } catch (err) {
    console.warn(`[cron] persistCronLog error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export default {
  async scheduled(_event: ScheduledEvent, env: CronEnv, ctx: ExecutionContext): Promise<void> {
    const startedAt = Date.now();
    ctx.waitUntil(
      runWatchlistSync(env)
        .then(async (summary) => {
          const ms = Date.now() - startedAt;
          const level = resolveCronLogLevel(summary);
          console.log(
            JSON.stringify({
              ts: new Date().toISOString(),
              level,
              event: "cron_sync",
              ms,
              ...summary,
            }),
          );
          await persistCronLog(env, level, "cron_sync", ms, summary as unknown as Record<string, unknown>);
        })
        .catch(async (err) => {
          const ms = Date.now() - startedAt;
          const errorMsg = err instanceof Error ? err.message : String(err);
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              level: "error",
              event: "cron_sync_fatal",
              ms,
              error: errorMsg,
            }),
          );
          await persistCronLog(env, "error", "cron_sync_fatal", ms, { error: errorMsg });
        }),
    );
  },
};
