import {
  decryptSecret,
  evaluatePriceAlertDecision,
} from "../../shared/discord.ts";
import {
  buildSpotlightDiscordEmbeds,
  classifyDiscordError,
  compactKoKey,
  pickNextScanTarget,
  resolveJobWebhookTarget,
  selectDealsToPush,
  type DiscordPushHistoryEntry,
} from "../../shared/discordPush.ts";
import {
  buildItemOptionExtraParams,
  decodePotentials,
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
  /** Dedicated 32+ char key matching Pages WEBHOOK_ENCRYPTION_KEY for AES-GCM decryption */
  WEBHOOK_ENCRYPTION_KEY?: string;
  /** Optional public URL of the PUMS web app (e.g. https://pums.pages.dev) for Discord Embed links/icons */
  PUBLIC_APP_URL?: string;
}

interface DiscordPushConfigRow {
  id: string;
  default_webhook_url_enc: string | null;
  enabled: boolean;
  cooldown_minutes: number;
  top_n: number;
}

interface DiscordJobRuleRow {
  job_id: SpotlightJobId;
  enabled: boolean;
  webhook_url_enc: string | null;
  thread_id: string | null;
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
  item_key: string;
  avg_price_30d: number | null;
}

interface PendingWatchlistAlert {
  item: WatchlistItem;
  minPrice: number;
  onSaleCount: number;
  hasMore: boolean;
}

const UPSTREAM_HOST = "https://rebirth-maple.com";
const UPSTREAM_BASE = `${UPSTREAM_HOST}/api/marketplace`;
const UPSTREAM_UA = "PUMS-Market-Companion/1.0";
const MAX_WATCHLIST_ITEMS_DEFAULT = 20;
const MAX_WATCHLIST_ITEMS_WITH_PUSH = 10;
const SUBREQUEST_HARD_CAP = 44;
const REQUEST_SPACING_MS = 400;
const RETENTION_DAYS = 30;
const BENCHMARK_CACHE_RETENTION_DAYS = 7;
const LOCALE_CACHE_TTL_MS = 6 * 3600 * 1000;

const SPOTLIGHT_PRESETS: ReadonlyArray<{ job: SpotlightJobId; slot: SpotlightSlot }> =
  SPOTLIGHT_JOB_ORDER.flatMap((job) => [
    { job, slot: "weapon" as const },
    { job, slot: "armour_accessory" as const },
  ]);

let cachedLocaleMap: Map<string, string> | null = null;
let cachedLocaleFetchedAt = 0;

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

function formatMesoZh(val: number): string {
  if (val >= 1e8) return `${(val / 1e8).toFixed(2).replace(/\.?0+$/, "")} 億`;
  if (val >= 1e4) return `${(val / 1e4).toFixed(1).replace(/\.0$/, "")} 萬`;
  return val.toLocaleString("en-US");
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
    return fetch(webhookUrl, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
  };

  try {
    let res = await sendOnce();
    if (res.status === 429 && budget.canSpend(1)) {
      const retryAfterSec = Number(res.headers.get("Retry-After") ?? "0");
      if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 2) {
        await sleep(Math.ceil(retryAfterSec * 1000));
        res = await sendOnce();
      }
    }
    const bodyText = res.ok ? "" : await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, bodyText };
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
}): Promise<{
  ok: true;
  response: SpotlightResponse;
  scopeKey: string;
} | { ok: false; skipped: string; scopeKey: string }> {
  const { env, budget, job, slot, statOp, statPct, reservedAfterScan, now } = params;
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
    if (i > 0) await sleep(REQUEST_SPACING_MS);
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
    await sleep(REQUEST_SPACING_MS);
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

async function dispatchWatchlistDiscordAlerts(params: {
  env: CronEnv;
  baseDb: string;
  dbHeaders: Record<string, string>;
  defaultWebhookUrl: string | null;
  alerts: PendingWatchlistAlert[];
  budget: SubrequestBudget;
  nowIso: string;
}): Promise<number> {
  const { env, baseDb, dbHeaders, defaultWebhookUrl, alerts, budget, nowIso } = params;
  if (!defaultWebhookUrl || alerts.length === 0 || !budget.canSpend(2)) {
    return 0;
  }

  const publicUrl = env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "") || "";
  const batch = alerts.slice(0, 10);
  const embeds = batch.map(({ item, minPrice, onSaleCount, hasMore }) => {
    const displayName = item.item_name_zhtw || item.item_name_ko;
    const target = item.target_price ?? minPrice;
    const pot = decodePotentials(item.extra_filter);
    const potText =
      pot && pot.lines.length > 0
        ? `${pot.gradeLabel ? `[${pot.gradeLabel}] ` : ""}${pot.lines.join(" / ")}`
        : null;

    const fields = [
      {
        name: "目前最低價",
        value: `**${formatMesoZh(minPrice)}** (${minPrice.toLocaleString("en-US")})`,
        inline: true,
      },
      { name: "目標提醒價", value: `≤ ${formatMesoZh(target)}`, inline: true },
      { name: "在售件數", value: `${onSaleCount}${hasMore ? "+" : ""} 件`, inline: true },
    ];
    if (potText) {
      fields.push({ name: "追蹤潛能", value: potText, inline: false });
    }

    const fileParam = encodeURIComponent(`${item.item_name_ko}.png`);
    const embed: Record<string, unknown> = {
      title: `🔔 追蹤清單低價達標：${displayName}`,
      color: 0x15803d,
      fields,
      thumbnail: {
        url: publicUrl
          ? `${publicUrl}/api/dict/image?file=${fileParam}`
          : `${UPSTREAM_HOST}/images/items/${fileParam}`,
      },
      timestamp: nowIso,
    };
    if (publicUrl) {
      embed.url = `${publicUrl}/?q=${encodeURIComponent(displayName)}`;
    }
    return embed;
  });

  const postRes = await postToDiscordWebhook(
    defaultWebhookUrl,
    { username: "PUMS 交易所低價提醒", embeds },
    budget,
  );
  if (!postRes.ok) {
    return 0;
  }

  const rowsToUpdate = batch.map((alerted) => ({
    id: alerted.item.id,
    item_key: alerted.item.item_key,
    item_code: alerted.item.item_code,
    item_main_type: alerted.item.item_main_type,
    item_sub_type: alerted.item.item_sub_type,
    item_name_ko: alerted.item.item_name_ko,
    item_name_zhtw: alerted.item.item_name_zhtw,
    extra_filter: alerted.item.extra_filter ?? {},
    target_price: alerted.item.target_price,
    is_active: alerted.item.is_active,
    last_synced_at: nowIso,
    last_alerted_at: nowIso,
    last_alerted_price: alerted.minPrice,
  }));

  if (budget.canSpend(1)) {
    budget.consume(1);
    await fetch(`${baseDb}/rest/v1/watchlist_items?on_conflict=id`, {
      method: "POST",
      headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rowsToUpdate),
    }).catch(() => {});
  }
  return batch.length;
}

export async function runWatchlistSync(env: CronEnv, now = new Date()): Promise<{
  skippedReason?: string;
  attempted: number;
  written: number;
  pruned: boolean;
  watchlistAlertsDelivered?: number;
  spotlightDealsPushed?: number;
  subrequestsUsed?: number;
  spotlight?: { scopeKey: string; matches: number; skipped?: string };
}> {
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

  // Daily retention cleanup at 00:00–00:09 UTC
  let pruned = false;
  if (now.getUTCHours() === 0 && now.getUTCMinutes() < 10) {
    const cutoff = new Date(nowMs - RETENTION_DAYS * 86400 * 1000).toISOString();
    budget.consume(1);
    const pruneRes = await fetch(
      `${baseDb}/rest/v1/price_snapshots?captured_at=lt.${encodeURIComponent(cutoff)}`,
      { method: "DELETE", headers: dbHeaders },
    );
    if (pruneRes.ok) pruned = true;

    const benchCutoff = new Date(
      nowMs - BENCHMARK_CACHE_RETENTION_DAYS * 86400 * 1000,
    ).toISOString();
    budget.consume(1);
    await fetch(
      `${baseDb}/rest/v1/benchmark_cache?updated_at=lt.${encodeURIComponent(benchCutoff)}`,
      { method: "DELETE", headers: dbHeaders },
    ).catch(() => {});

    budget.consume(1);
    await fetch(
      `${baseDb}/rest/v1/discord_push_history?last_pushed_at=lt.${encodeURIComponent(cutoff)}`,
      { method: "DELETE", headers: dbHeaders },
    ).catch(() => {});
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
  const encKey = env.WEBHOOK_ENCRYPTION_KEY?.trim() || null;
  const defaultWebhookUrl =
    encKey && pushCfg?.default_webhook_url_enc
      ? await decryptSecret(pushCfg.default_webhook_url_enc, encKey)
      : null;

  const nextPushTarget =
    pushCfg?.enabled && encKey
      ? pickNextScanTarget(
          pushRules.map((r) => ({
            jobId: r.job_id,
            enabled: r.enabled,
            hasWebhook: Boolean(r.webhook_url_enc),
            pushWeapon: r.push_weapon,
            pushArmour: r.push_armour,
            lastWeaponScannedAt: r.last_weapon_scanned_at,
            lastArmourScannedAt: r.last_armour_scanned_at,
          })),
          Boolean(defaultWebhookUrl),
        )
      : null;

  // Cap watchlist items per run to 10 when Spotlight push is active so Spotlight is never starved
  const watchlistLimit = nextPushTarget
    ? MAX_WATCHLIST_ITEMS_WITH_PUSH
    : MAX_WATCHLIST_ITEMS_DEFAULT;

  // 3. Bulk read oldest-synced active watchlist items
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
  const items = wlRes.data ?? [];
  const bucketTs = floor5MinBucket(now);
  const snapshotsToInsert: Record<string, unknown>[] = [];
  const syncedIds: string[] = [];
  const rearmIds: string[] = [];
  const triggeredWatchlistAlerts: PendingWatchlistAlert[] = [];
  let hitRateLimit = false;

  // 4. Poll /itemOption (PRICE_ASC) for each watchlist item
  for (let idx = 0; idx < items.length; idx++) {
    if (!budget.canSpend(4)) break;
    const item = items[idx];
    if (idx > 0) await sleep(REQUEST_SPACING_MS);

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
    if (decision === "trigger" && lowest) {
      triggeredWatchlistAlerts.push({
        item,
        minPrice: lowest.price,
        onSaleCount: filtered.length,
        hasMore,
      });
    } else if (decision === "rearm") {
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

  // 6. Dispatch Watchlist target-price alerts via default Discord Webhook (if enabled)
  const watchlistAlertsDelivered =
    pushCfg?.enabled && defaultWebhookUrl
      ? await dispatchWatchlistDiscordAlerts({
          env,
          baseDb,
          dbHeaders,
          defaultWebhookUrl,
          alerts: triggeredWatchlistAlerts,
          budget,
          nowIso,
        })
      : 0;

  // 7. Run Spotlight Deal Push (if enabled) or fallback 10-preset cache prewarm
  let spotlight: { scopeKey: string; matches: number; skipped?: string } | undefined;
  let spotlightDealsPushed = 0;

  if (!hitRateLimit && budget.canSpend(8)) {
    if (nextPushTarget && pushCfg && encKey) {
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

      // Reserve 7 subrequests: snapshot upsert + history read + benchmark read + locale + Discord POST + history upsert + rule PATCH
      const scanRes = await scanSpotlightVariants({
        env,
        budget,
        job: nextPushTarget.jobId,
        slot: nextPushTarget.slot,
        statOp: scanOp,
        statPct: scanPct,
        reservedAfterScan: 7,
        now,
      });

      if (!scanRes.ok) {
        spotlight = { scopeKey: scanRes.scopeKey, matches: 0, skipped: scanRes.skipped };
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
        let disableDefaultWebhook = false;

        if (deals.length > 0) {
          const jobUrl = rule.webhook_url_enc
            ? await decryptSecret(rule.webhook_url_enc, encKey)
            : null;
          const target = resolveJobWebhookTarget(defaultWebhookUrl, {
            webhookUrl: jobUrl,
            threadId: rule.thread_id,
          });

          if (target) {
            // Fetch 30d avg benchmarks for the <=5 selected deals
            const avgMap = new Map<string, number | null>();
            const inKeys = deals.map((d) => escapePostgrestInToken(d.variant.variantId)).join(",");
            const benchRes = await fetchJson<BenchmarkCacheRow[]>(
              `${baseDb}/rest/v1/benchmark_cache?select=item_key,avg_price_30d&item_key=in.(${encodeURIComponent(inKeys)})`,
              budget,
              { headers: dbHeaders },
            );
            for (const b of benchRes.data ?? []) {
              avgMap.set(b.item_key, b.avg_price_30d);
            }

            // Resolve zh-TW names (cached 6h in isolate)
            const localeMap = await loadZhTwLocaleMap(env, budget, nowMs);
            const embeds = buildSpotlightDiscordEmbeds({
              jobId: nextPushTarget.jobId,
              slot: nextPushTarget.slot,
              op: ruleOp,
              threshold: ruleThreshold,
              deals,
              resolveZhTwName: (ko) => localeMap.get(compactKoKey(ko)) ?? ko,
              avgPriceByVariantId: avgMap,
              publicAppUrl: env.PUBLIC_APP_URL,
              nowIso,
            });

            const postRes = await postToDiscordWebhook(
              target.url,
              {
                username: `PUMS ${SPOTLIGHT_JOBS[nextPushTarget.jobId].labelZh}撿便宜快報`,
                embeds,
              },
              budget,
            );

            if (postRes.ok) {
              spotlightDealsPushed = deals.length;
              jobErrorPatch = null;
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
                ).catch(() => {});
              }
            } else {
              const classified = classifyDiscordError(postRes.status, postRes.bodyText, target.via);
              jobErrorPatch = classified.codeKey;
              disableJob = classified.disableJob;
              disableDefaultWebhook = classified.disableDefaultWebhook;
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
          ).catch(() => {});
        }
        if (disableDefaultWebhook && budget.canSpend(1)) {
          budget.consume(1);
          await fetch(`${baseDb}/rest/v1/discord_push_config?id=eq.default`, {
            method: "PATCH",
            headers: dbHeaders,
            body: JSON.stringify({ enabled: false }),
          }).catch(() => {});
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
  }

  return {
    attempted: items.length,
    written: snapshotsToInsert.length,
    pruned,
    watchlistAlertsDelivered,
    spotlightDealsPushed,
    subrequestsUsed: budget.used,
    spotlight,
  };
}

export default {
  async scheduled(_event: ScheduledEvent, env: CronEnv, ctx: ExecutionContext): Promise<void> {
    const startedAt = Date.now();
    ctx.waitUntil(
      runWatchlistSync(env)
        .then((summary) => {
          console.log(
            JSON.stringify({
              ts: new Date().toISOString(),
              level: "info",
              event: "cron_sync",
              ms: Date.now() - startedAt,
              ...summary,
            }),
          );
        })
        .catch((err) => {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              level: "error",
              event: "cron_sync_fatal",
              ms: Date.now() - startedAt,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }),
    );
  },
};
