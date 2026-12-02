import { evaluatePriceAlertDecision } from "../../shared/discord.ts";
import {
  buildDealTooltipPayload,
  buildSpotlightDiscordEmbeds,
  buildSummaryDiscordEmbed,
  buildTop5BoardPayload,
  classifyDiscordError,
  compactKoKey,
  extractWebhookId,
  getTaiwanTimeParts,
  isWithinPreSummaryWindow,
  pickNextScanTarget,
  resolveJobWebhookTarget,
  selectDealsToPush,
  type DiscordPushHistoryEntry,
} from "../../shared/discordPush.ts";
import { buildSignedBoardUrl, buildSignedTooltipUrl } from "../../shared/tooltipCard.ts";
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
  push_on_price_drop?: boolean;
  min_drop_pct?: number;
  summary_enabled?: boolean;
  summary_hours_tw?: number[];
  summary_replace_previous?: boolean;
  summary_top_n?: number;
  last_summary_slot_key?: string | null;
}

interface DiscordJobRuleRow {
  job_id: SpotlightJobId;
  enabled: boolean;
  webhook_url: string | null;
  webhook_id?: string | null;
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
  weapon_baseline_seeded?: boolean;
  armour_baseline_seeded?: boolean;
  last_summary_message_ids?: Record<string, string> | null;
  last_summary_top5?: Record<string, Record<string, number>> | null;
}

interface BaseFingerprintEntry {
  fp: string;
  variants: SpotlightVariant[];
  updatedAt: string;
}

interface SpotlightSnapshotRow {
  scope_key: string;
  payload?: SpotlightResponse;
  fetched_at?: string;
  base_fingerprints?: Record<string, BaseFingerprintEntry> | null;
  sweep_complete?: boolean;
  dirty_remaining?: number;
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
  waitForMessage = false,
): Promise<{ ok: boolean; status: number; bodyText: string; messageId?: string }> {
  if (!budget.canSpend(1)) {
    return { ok: false, status: 0, bodyText: "budget_exhausted" };
  }
  const targetUrl = waitForMessage ? `${webhookUrl}?wait=true` : webhookUrl;

  const sendOnce = async () => {
    budget.consume(1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      return await fetch(targetUrl, {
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
      if (waitForMessage) {
        const text = await res.text().catch(() => "");
        let messageId: string | undefined;
        try {
          const parsed = JSON.parse(text) as { id?: unknown };
          if (typeof parsed?.id === "string" && parsed.id) messageId = parsed.id;
        } catch {
          // ignore non-JSON
        }
        return { ok: true, status: res.status, bodyText: text, messageId };
      }
      await res.body?.cancel().catch(() => {});
      return { ok: true, status: res.status, bodyText: "" };
    }
    const bodyText = await res.text().catch(() => "");
    return { ok: false, status: res.status, bodyText };
  } catch {
    return { ok: false, status: 0, bodyText: "network_error" };
  }
}

const FINGERPRINT_REVERIFY_MS = 6 * 3600 * 1000;
const MAX_GROUPED_PAGES_PER_SPEC = 4;
const HISTORY_CHUNK_SIZE = 15;

function computeBaseFingerprint(item: GroupedItem): string {
  return `${item.minPrice}:${item.maxPrice}:${item.onSaleCount}:${item.latestCreatedAt ?? ""}`;
}

async function scanSpotlightVariants(params: {
  env: CronEnv;
  budget: SubrequestBudget;
  job: SpotlightJobId;
  slot: SpotlightSlot;
  statOp: SpotlightStatOp;
  statPct: number;
  ruleMaxPrice?: number | null;
  existingFingerprints?: Record<string, BaseFingerprintEntry> | null;
  reservedAfterScan: number;
  now: Date;
  requestSpacingMs?: number;
}): Promise<{
  ok: true;
  response: SpotlightResponse;
  scopeKey: string;
  baseFingerprints: Record<string, BaseFingerprintEntry>;
  sweepComplete: boolean;
  dirtyRemaining: number;
} | { ok: false; skipped: string; scopeKey: string }> {
  const {
    env,
    budget,
    job,
    slot,
    statOp,
    statPct,
    ruleMaxPrice = null,
    existingFingerprints = null,
    reservedAfterScan,
    now,
    requestSpacingMs = REQUEST_SPACING_MS,
  } = params;
  const scopeKey = buildSpotlightScopeKey(job, slot, statOp, statPct);
  const queries = buildSpotlightGroupedQueries(job, slot, statOp, statPct);
  if (queries.length === 0) {
    return { ok: false, skipped: "empty_query_spec", scopeKey };
  }

  const candidateMap = new Map<
    string,
    { base: GroupedItem; options: Set<string>; optionFps: Map<string, string> }
  >();
  let groupedSucceeded = 0;
  let totalGroupedCalls = 0;
  let stage1Complete = true;

  // Stage 1: Paginate /items/grouped (up to 4 pages per spec, early-stopping on maxPrice)
  for (let i = 0; i < queries.length; i++) {
    const spec = queries[i];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_GROUPED_PAGES_PER_SPEC; page++) {
      if (!budget.canSpend(1 + reservedAfterScan)) {
        if (groupedSucceeded === 0) {
          return { ok: false, skipped: "budget_exhausted_grouped", scopeKey };
        }
        stage1Complete = false;
        break;
      }
      if (totalGroupedCalls > 0 && requestSpacingMs > 0) await sleep(requestSpacingMs);
      totalGroupedCalls += 1;

      const qs = new URLSearchParams({
        itemCategory: spec.itemCategory,
        option: spec.option,
        sort: "PRICE_ASC",
        size: "50",
      });
      if (cursor) qs.set("cursor", cursor);

      const res = await fetchJson<UpstreamEnvelope<PagedResponse<GroupedItem>>>(
        `${UPSTREAM_BASE}/items/grouped?${qs.toString()}`,
        budget,
        { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
        env,
      );
      if (res.status === 403 || res.status === 429 || res.status === 503) {
        return { ok: false, skipped: `rate_limited_${res.status}`, scopeKey };
      }
      if (!res.ok || res.data?.code !== "SUCCESS") {
        stage1Complete = false;
        break;
      }
      groupedSucceeded += 1;

      const pageItems = res.data.data.items ?? [];
      for (const item of pageItems) {
        if (!matchesJobRequirement(item.itemRequirement?.jobs, job, slot, item.itemSubType)) continue;
        const baseKey = `${item.itemMainType}:${item.itemSubType ?? ""}:${item.itemCode}`;
        const fp = computeBaseFingerprint(item);
        const existing = candidateMap.get(baseKey);
        if (!existing) {
          candidateMap.set(baseKey, {
            base: item,
            options: new Set([spec.option]),
            optionFps: new Map([[spec.option, fp]]),
          });
        } else {
          existing.options.add(spec.option);
          existing.optionFps.set(spec.option, fp);
          if (item.minPrice < existing.base.minPrice) {
            existing.base = item;
          }
        }
      }

      const lastItem = pageItems[pageItems.length - 1];
      if (
        !res.data.data.hasNext ||
        !res.data.data.nextCursor ||
        (ruleMaxPrice != null && lastItem && lastItem.minPrice > ruleMaxPrice)
      ) {
        break;
      }
      cursor = res.data.data.nextCursor;
    }
  }

  if (groupedSucceeded === 0) {
    return { ok: false, skipped: "grouped_all_failed", scopeKey };
  }

  // Stage 2: Fingerprint-gated delta diff against cached base_fingerprints
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const prevFpMap = existingFingerprints ?? {};
  // If Stage 1 exited early due to budget/error, preserve unvisited cached fingerprints
  const nextFingerprints: Record<string, BaseFingerprintEntry> = stage1Complete
    ? {}
    : { ...prevFpMap };
  const dirtyQueue: Array<{
    baseKey: string;
    base: GroupedItem;
    options: Set<string>;
    fp: string;
    isNew: boolean;
  }> = [];

  for (const [baseKey, entry] of candidateMap.entries()) {
    const compositeFp =
      entry.optionFps.size <= 1
        ? ([...entry.optionFps.values()][0] ?? computeBaseFingerprint(entry.base))
        : [...entry.optionFps.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([opt, f]) => `${opt}=${f}`)
            .join("|");
    const cached = prevFpMap[baseKey];
    const cachedTs = cached?.updatedAt ? Date.parse(cached.updatedAt) : NaN;
    if (
      cached &&
      cached.fp === compositeFp &&
      Number.isFinite(cachedTs) &&
      nowMs - cachedTs < FINGERPRINT_REVERIFY_MS
    ) {
      nextFingerprints[baseKey] = cached;
    } else {
      if (cached) {
        // Keep previous variants as temporary fallback if budget runs out before drilling down
        nextFingerprints[baseKey] = cached;
      }
      dirtyQueue.push({
        baseKey,
        base: entry.base,
        options: entry.options,
        fp: compositeFp,
        isNew: !cached,
      });
    }
  }

  // Sort dirty queue: never-scanned first -> within maxPrice first -> minPrice ASC
  dirtyQueue.sort((a, b) => {
    if (a.isNew !== b.isNew) return a.isNew ? -1 : 1;
    if (ruleMaxPrice != null) {
      const aUnder = a.base.minPrice <= ruleMaxPrice;
      const bUnder = b.base.minPrice <= ruleMaxPrice;
      if (aUnder !== bUnder) return aUnder ? -1 : 1;
    }
    return a.base.minPrice - b.base.minPrice;
  });

  // Stage 3: Multi-tick drill-down into /items/grouped/options for dirty base items
  let transientFailures = 0;
  let scannedDirty = 0;
  let dirtyRemaining = 0;

  for (let i = 0; i < dirtyQueue.length; i++) {
    const entry = dirtyQueue[i];
    const optionList = entry.options.size > 0 ? [...entry.options] : [""];
    if (!budget.canSpend(optionList.length + reservedAfterScan)) {
      dirtyRemaining = dirtyQueue.length - i;
      break;
    }

    const baseVariantMap = new Map<string, SpotlightVariant>();
    let baseFailed = false;

    for (let oi = 0; oi < optionList.length; oi++) {
      const opt = optionList[oi];
      let optCursor: string | null = null;

      // Allow up to 2 pages (200 variants) per option when hasNext & within maxPrice
      for (let optPage = 0; optPage < 2; optPage++) {
        if (optPage > 0 && !budget.canSpend(1 + reservedAfterScan)) break;
        if (requestSpacingMs > 0) await sleep(requestSpacingMs);

        const qs = new URLSearchParams({
          itemCode: entry.base.itemCode,
          itemMainType: entry.base.itemMainType,
          sort: "PRICE_ASC",
          size: "100",
        });
        if (entry.base.itemSubType) qs.set("itemSubType", entry.base.itemSubType);
        if (opt) qs.set("option", opt);
        if (optCursor) qs.set("cursor", optCursor);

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
          baseFailed = true;
          if (transientFailures > 1) {
            return { ok: false, skipped: `options_aborted_${res.status}`, scopeKey };
          }
          break;
        }

        const pageItems = res.data.data.items ?? [];
        for (const item of pageItems) {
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
          const existing = baseVariantMap.get(variantId);
          if (!existing || next.minPrice < existing.minPrice) {
            baseVariantMap.set(variantId, next);
          }
        }

        const lastOpt = pageItems[pageItems.length - 1];
        if (
          !res.data.data.hasNext ||
          !res.data.data.nextCursor ||
          (ruleMaxPrice != null && lastOpt && lastOpt.minPrice > ruleMaxPrice)
        ) {
          break;
        }
        optCursor = res.data.data.nextCursor;
      }

      if (baseFailed) break;
    }

    if (!baseFailed) {
      nextFingerprints[entry.baseKey] = {
        fp: entry.fp,
        variants: [...baseVariantMap.values()],
        updatedAt: nowIso,
      };
      scannedDirty += 1;
    } else {
      dirtyRemaining += 1;
    }
  }

  // Stage 4: Merge all surviving base_fingerprints into full-market sorted variants
  const variantMap = new Map<string, SpotlightVariant>();
  for (const fpEntry of Object.values(nextFingerprints)) {
    for (const v of fpEntry.variants) {
      const existing = variantMap.get(v.variantId);
      if (!existing || v.minPrice < existing.minPrice) {
        variantMap.set(v.variantId, v);
      }
    }
  }

  const variants = [...variantMap.values()].sort(
    (a, b) => a.minPrice - b.minPrice || b.onSaleCount - a.onSaleCount,
  );
  const sweepComplete = stage1Complete && dirtyRemaining === 0;
  return {
    ok: true,
    scopeKey,
    baseFingerprints: nextFingerprints,
    sweepComplete,
    dirtyRemaining,
    response: {
      job,
      slot,
      statOp,
      statPct,
      fetchedAt: nowIso,
      totalMatches: variants.length,
      truncated: !sweepComplete,
      candidatesScanned: scannedDirty,
      variants,
    },
  };
}

export type DiscordPushReason =
  | "pushed"
  | "baseline_seeded"
  | "no_matching_variants"
  | "all_deduped_or_filtered"
  | "global_disabled"
  | "no_eligible_job"
  | "config_read_error"
  | "rules_read_error"
  | "history_read_error"
  | "history_claim_error"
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

export interface SummaryDispatchResult {
  slotKey: string;
  jobsSent: number;
  jobsFailed: number;
  skipped?: string;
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
  summaryDispatch?: SummaryDispatchResult;
}

export interface RunWatchlistSyncOptions {
  requestSpacingMs?: number;
  runWatchlist?: boolean;
}

const PRE_SUMMARY_STALE_MS = 12 * 60_000;
const SUMMARY_STALE_WARNING_MS = 60 * 60_000;
const SUMMARY_WEBHOOK_SPACING_MS = 650;

function findPreviousRank1VariantId(
  prevTop5: Readonly<Record<string, number>> | null | undefined,
): string | null {
  if (!prevTop5) return null;
  let bestId: string | null = null;
  let bestPrice = Infinity;
  for (const [id, price] of Object.entries(prevTop5)) {
    if (typeof price === "number" && Number.isFinite(price) && price < bestPrice) {
      bestPrice = price;
      bestId = id;
    }
  }
  return bestId;
}

async function runSummaryDispatchTick(params: {
  env: CronEnv;
  baseDb: string;
  dbHeaders: Record<string, string>;
  serviceKey: string;
  budget: SubrequestBudget;
  pushCfg: DiscordPushConfigRow;
  pushRules: DiscordJobRuleRow[];
  slotKey: string;
  timeLabel: string;
  nowIso: string;
  nowMs: number;
  requestSpacingMs: number;
}): Promise<SummaryDispatchResult> {
  const {
    env,
    baseDb,
    dbHeaders,
    serviceKey,
    budget,
    pushCfg,
    pushRules,
    slotKey,
    timeLabel,
    nowIso,
    nowMs,
    requestSpacingMs,
  } = params;

  // 1. Atomic conditional PATCH on last_summary_slot_key (exact-once guarantee across */2 ticks)
  if (!budget.canSpend(1)) {
    return { slotKey, jobsSent: 0, jobsFailed: 0, skipped: "budget_exhausted" };
  }
  budget.consume(1);
  const claimRes = await fetch(
    `${baseDb}/rest/v1/discord_push_config?id=eq.default&or=(last_summary_slot_key.is.null,last_summary_slot_key.neq.${encodeURIComponent(slotKey)})`,
    {
      method: "PATCH",
      headers: { ...dbHeaders, Prefer: "return=representation" },
      body: JSON.stringify({ last_summary_slot_key: slotKey }),
    },
  ).catch(() => null);
  if (!claimRes?.ok) {
    return { slotKey, jobsSent: 0, jobsFailed: 0, skipped: `watermark_error_${claimRes?.status ?? 0}` };
  }
  const claimedRows = (await claimRes.json().catch(() => [])) as unknown[];
  if (!Array.isArray(claimedRows) || claimedRows.length !== 1) {
    return { slotKey, jobsSent: 0, jobsFailed: 0, skipped: "already_claimed" };
  }

  // 2. Gather eligible jobs in SPOTLIGHT_JOB_ORDER
  const byJob = new Map(pushRules.map((r) => [r.job_id, r]));
  const eligibleJobs: Array<{
    rule: DiscordJobRuleRow;
    targetUrl: string;
    slots: Array<{
      slot: SpotlightSlot;
      op: SpotlightStatOp;
      threshold: number;
      maxPrice: number | null;
      scopeKey: string;
    }>;
  }> = [];

  for (const jobId of SPOTLIGHT_JOB_ORDER) {
    const rule = byJob.get(jobId);
    if (!rule || !rule.enabled) continue;
    const targetUrl = resolveJobWebhookTarget(rule.webhook_url);
    if (!targetUrl) continue;
    const slots: Array<{
      slot: SpotlightSlot;
      op: SpotlightStatOp;
      threshold: number;
      maxPrice: number | null;
      scopeKey: string;
    }> = [];
    if (rule.push_weapon) {
      slots.push({
        slot: "weapon",
        op: rule.weapon_op,
        threshold: rule.weapon_threshold,
        maxPrice: rule.weapon_max_price,
        scopeKey: buildSpotlightScopeKey(jobId, "weapon", rule.weapon_op, rule.weapon_threshold),
      });
    }
    if (rule.push_armour) {
      slots.push({
        slot: "armour_accessory",
        op: rule.armour_op,
        threshold: rule.armour_threshold,
        maxPrice: rule.armour_max_price,
        scopeKey: buildSpotlightScopeKey(
          jobId,
          "armour_accessory",
          rule.armour_op,
          rule.armour_threshold,
        ),
      });
    }
    if (slots.length > 0) {
      eligibleJobs.push({ rule, targetUrl, slots });
    }
  }

  if (eligibleJobs.length === 0) {
    return { slotKey, jobsSent: 0, jobsFailed: 0, skipped: "no_eligible_job" };
  }

  // 3. Batch-read all needed spotlight_snapshots (1 subrequest, ZERO upstream market calls!)
  const allScopeKeys = [...new Set(eligibleJobs.flatMap((j) => j.slots.map((s) => s.scopeKey)))];
  const inScopes = allScopeKeys.map((k) => escapePostgrestInToken(k)).join(",");
  const snapRes = await fetchJson<SpotlightSnapshotRow[]>(
    `${baseDb}/rest/v1/spotlight_snapshots?select=scope_key,payload,fetched_at&scope_key=in.(${encodeURIComponent(inScopes)})`,
    budget,
    { headers: dbHeaders },
  );
  if (!snapRes.ok) {
    // Roll back watermark on transient DB failure so we never broadcast false "0 items" or wipe last_summary_top5
    if (budget.canSpend(1)) {
      budget.consume(1);
      await fetch(`${baseDb}/rest/v1/discord_push_config?id=eq.default`, {
        method: "PATCH",
        headers: { ...dbHeaders, Prefer: "return=minimal" },
        body: JSON.stringify({ last_summary_slot_key: pushCfg.last_summary_slot_key ?? null }),
      }).catch(() => {});
    }
    return { slotKey, jobsSent: 0, jobsFailed: 0, skipped: `snapshot_read_error_${snapRes.status}` };
  }
  const snapByScope = new Map<string, SpotlightSnapshotRow>();
  for (const row of snapRes.data ?? []) {
    snapByScope.set(row.scope_key, row);
  }

  // 4. Compute Top-N (5 or 10) per (job, slot) & collect variantIds for 1 batch benchmark_cache read
  const summaryTopN: 5 | 10 = pushCfg.summary_top_n === 5 ? 5 : 10;
  const topNByJobSlot = new Map<string, { variants: SpotlightVariant[]; staleWarning: boolean }>();
  const allVariantIds = new Set<string>();

  for (const job of eligibleJobs) {
    for (const s of job.slots) {
      const snap = snapByScope.get(s.scopeKey);
      const fetchedMs = snap?.fetched_at ? Date.parse(snap.fetched_at) : NaN;
      const staleWarning = !Number.isFinite(fetchedMs) || nowMs - fetchedMs > SUMMARY_STALE_WARNING_MS;
      const rawVariants = snap?.payload?.variants ?? [];
      const topItems = rawVariants
        .filter((v) => s.maxPrice == null || v.minPrice <= s.maxPrice)
        .toSorted((a, b) => a.minPrice - b.minPrice || b.onSaleCount - a.onSaleCount)
        .slice(0, summaryTopN);
      topNByJobSlot.set(`${job.rule.job_id}:${s.slot}`, { variants: topItems, staleWarning });
      for (const v of topItems) allVariantIds.add(v.variantId);
    }
  }

  // 5. Batch-read 30d benchmark averages (1 subrequest)
  const avgMap = new Map<string, number | null>();
  if (allVariantIds.size > 0 && budget.canSpend(1)) {
    const inKeys = [...allVariantIds].slice(0, 80).map((id) => escapePostgrestInToken(id)).join(",");
    const benchRes = await fetchJson<BenchmarkCacheRow[]>(
      `${baseDb}/rest/v1/benchmark_cache?select=canonical_key,avg_price_30d&canonical_key=in.(${encodeURIComponent(inKeys)})`,
      budget,
      { headers: dbHeaders },
    );
    for (const b of benchRes.data ?? []) {
      avgMap.set(b.canonical_key, b.avg_price_30d);
    }
  }

  // 6. Load zh-TW locale map (cached 6h in isolate)
  const localeMap = await loadZhTwLocaleMap(env, budget, nowMs);
  const resolveZhTwName = (ko: string) => localeMap.get(compactKoKey(ko)) ?? ko;
  const publicAppUrl = env.PUBLIC_APP_URL?.trim() || "";
  const replacePrevious = Boolean(pushCfg.summary_replace_previous);

  // 7. Send 1 Discord POST per job (combining weapon + armour boards) with 650ms shared-webhook pacing
  const seenWebhooks = new Set<string>();
  let jobsSent = 0;
  let jobsFailed = 0;

  for (const job of eligibleJobs) {
    if (!budget.canSpend(1)) break;

    const embeds: Array<Record<string, unknown>> = [];
    const nextTop5Record: Record<string, Record<string, number>> = {
      ...(job.rule.last_summary_top5 ?? {}),
    };

    for (const s of job.slots) {
      const entry = topNByJobSlot.get(`${job.rule.job_id}:${s.slot}`) ?? {
        variants: [],
        staleWarning: true,
      };
      const prevSlotPrices = job.rule.last_summary_top5?.[s.slot] ?? null;
      const prevRank1 = findPreviousRank1VariantId(prevSlotPrices);

      if (entry.variants.length === 0) {
        embeds.push(
          buildSummaryDiscordEmbed({
            jobId: job.rule.job_id,
            slot: s.slot,
            op: s.op,
            threshold: s.threshold,
            itemCount: 0,
            staleWarning: entry.staleWarning,
            publicAppUrl,
            nowIso,
            summaryTopN,
          }),
        );
      } else {
        const chunks: Array<{ slice: SpotlightVariant[]; offset: number; range?: string }> = [];
        if (summaryTopN === 10 && entry.variants.length > 5) {
          chunks.push({ slice: entry.variants.slice(0, 5), offset: 0, range: "#1–#5" });
          chunks.push({
            slice: entry.variants.slice(5, 10),
            offset: 5,
            range: `#6–#${entry.variants.length}`,
          });
        } else {
          chunks.push({ slice: entry.variants.slice(0, 5), offset: 0 });
        }

        for (const chunk of chunks) {
          let boardUrl: string | undefined;
          if (publicAppUrl) {
            const boardPayload = buildTop5BoardPayload({
              jobId: job.rule.job_id,
              slot: s.slot,
              op: s.op,
              threshold: s.threshold,
              variants: chunk.slice,
              resolveZhTwName,
              avgPriceByVariantId: avgMap,
              previousTop5Prices: prevSlotPrices,
              previousRank1VariantId: prevRank1,
              snapshotTimeLabel: timeLabel,
              rankOffset: chunk.offset,
            });
            boardUrl = (await buildSignedBoardUrl(publicAppUrl, boardPayload, serviceKey)) ?? undefined;
          }

          embeds.push(
            buildSummaryDiscordEmbed({
              jobId: job.rule.job_id,
              slot: s.slot,
              op: s.op,
              threshold: s.threshold,
              boardUrl,
              itemCount: entry.variants.length,
              staleWarning: entry.staleWarning,
              publicAppUrl,
              nowIso,
              summaryTopN,
              rankRange: chunk.range,
            }),
          );
        }
      }

      const curPrices: Record<string, number> = {};
      for (const v of entry.variants) {
        curPrices[v.variantId] = v.minPrice;
      }
      nextTop5Record[s.slot] = curPrices;
    }

    if (seenWebhooks.has(job.targetUrl) && requestSpacingMs > 0) {
      await sleep(SUMMARY_WEBHOOK_SPACING_MS);
    }
    seenWebhooks.add(job.targetUrl);

    const postRes = await postToDiscordWebhook(
      job.targetUrl,
      {
        username: `PUMS ${SPOTLIGHT_JOBS[job.rule.job_id].labelZh}定時 TOP ${summaryTopN}`,
        embeds,
      },
      budget,
      replacePrevious,
    );

    if (postRes.ok) {
      jobsSent += 1;
      const oldMsgId = job.rule.last_summary_message_ids?.combined;
      if (replacePrevious && oldMsgId && postRes.messageId && budget.canSpend(1)) {
        if (requestSpacingMs > 0) await sleep(500);
        budget.consume(1);
        await fetch(`${job.targetUrl}/messages/${encodeURIComponent(oldMsgId)}`, {
          method: "DELETE",
          headers: { "User-Agent": UPSTREAM_UA },
        }).catch(() => {});
      }

      if (budget.canSpend(1)) {
        budget.consume(1);
        const patchBody: Record<string, unknown> = {
          last_summary_top5: nextTop5Record,
        };
        if (replacePrevious && postRes.messageId) {
          patchBody.last_summary_message_ids = { combined: postRes.messageId };
        }
        await fetch(
          `${baseDb}/rest/v1/discord_job_rules?job_id=eq.${encodeURIComponent(job.rule.job_id)}`,
          {
            method: "PATCH",
            headers: dbHeaders,
            body: JSON.stringify(patchBody),
          },
        ).catch(() => {});
      }
    } else {
      jobsFailed += 1;
    }
  }

  return { slotKey, jobsSent, jobsFailed };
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

  // Daily retention cleanup once at 00:00–00:01 UTC via consolidated RPC (1 subrequest)
  let pruned = false;
  if (now.getUTCHours() === 0 && now.getUTCMinutes() < 2) {
    budget.consume(1);
    const pruneRes = await fetch(`${baseDb}/rest/v1/rpc/prune_old_records`, {
      method: "POST",
      headers: dbHeaders,
      body: "{}",
    });
    if (pruneRes.ok) pruned = true;
  }

  // 1. Read Discord Spotlight push config & job rules FIRST (2 subrequests)
  // so Summary Dispatch Ticks make ZERO upstream rebirth-maple.com calls!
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

  // 1b. Fixed-Time Top-5 Summary Dispatch Check (Dual-Plane CQRS: zero upstream calls!)
  const tw = getTaiwanTimeParts(nowMs);
  const summaryHours = Array.isArray(pushCfg?.summary_hours_tw) ? pushCfg.summary_hours_tw : [];
  const isSummaryTick =
    Boolean(pushCfg?.summary_enabled) &&
    summaryHours.includes(tw.hour) &&
    tw.minute < 20 &&
    pushCfg?.last_summary_slot_key !== tw.slotKey;

  if (isSummaryTick && pushCfg) {
    const summaryDispatch = await runSummaryDispatchTick({
      env,
      baseDb,
      dbHeaders,
      serviceKey,
      budget,
      pushCfg,
      pushRules,
      slotKey: tw.slotKey,
      timeLabel: tw.timeLabel,
      nowIso,
      nowMs,
      requestSpacingMs,
    });
    return {
      attempted: 0,
      written: 0,
      pruned,
      subrequestsUsed: budget.used,
      summaryDispatch,
    };
  }

  // 2. Check upstream market maintenance status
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

  // Read lightweight spotlight_snapshots metadata (NO base_fingerprints here to keep V8 CPU <10ms!)
  const snapshotMetaByScope = new Map<string, SpotlightSnapshotRow>();
  const shouldScanRuleScopes = Boolean(pushCfg?.enabled || pushCfg?.summary_enabled);
  if (shouldScanRuleScopes && pushRules.length > 0 && budget.canSpend(1)) {
    const scopeKeys: string[] = [];
    for (const r of pushRules) {
      if (!r.enabled || !r.webhook_url?.trim()) continue;
      if (r.push_weapon) {
        scopeKeys.push(buildSpotlightScopeKey(r.job_id, "weapon", r.weapon_op, r.weapon_threshold));
      }
      if (r.push_armour) {
        scopeKeys.push(
          buildSpotlightScopeKey(r.job_id, "armour_accessory", r.armour_op, r.armour_threshold),
        );
      }
    }
    if (scopeKeys.length > 0) {
      const inScopes = scopeKeys.map((k) => escapePostgrestInToken(k)).join(",");
      const snapMetaRes = await fetchJson<SpotlightSnapshotRow[]>(
        `${baseDb}/rest/v1/spotlight_snapshots?select=scope_key,fetched_at,sweep_complete,dirty_remaining&scope_key=in.(${encodeURIComponent(inScopes)})`,
        budget,
        { headers: dbHeaders },
      );
      if (snapMetaRes.ok && Array.isArray(snapMetaRes.data)) {
        for (const row of snapMetaRes.data) {
          snapshotMetaByScope.set(row.scope_key, row);
        }
      }
    }
  }

  const preSummaryWarm =
    Boolean(pushCfg?.summary_enabled) && isWithinPreSummaryWindow(nowMs, summaryHours, 16);

  const nextPushTarget = shouldScanRuleScopes
    ? pickNextScanTarget(
        pushRules.map((r) => {
          const wScope = buildSpotlightScopeKey(r.job_id, "weapon", r.weapon_op, r.weapon_threshold);
          const aScope = buildSpotlightScopeKey(
            r.job_id,
            "armour_accessory",
            r.armour_op,
            r.armour_threshold,
          );
          const wSnap = snapshotMetaByScope.get(wScope);
          const aSnap = snapshotMetaByScope.get(aScope);
          const wFetchedMs = wSnap?.fetched_at ? Date.parse(wSnap.fetched_at) : NaN;
          const aFetchedMs = aSnap?.fetched_at ? Date.parse(aSnap.fetched_at) : NaN;
          return {
            jobId: r.job_id,
            enabled: r.enabled,
            hasWebhook: Boolean(r.webhook_url?.trim()),
            pushWeapon: r.push_weapon,
            pushArmour: r.push_armour,
            lastWeaponScannedAt: r.last_weapon_scanned_at,
            lastArmourScannedAt: r.last_armour_scanned_at,
            weaponSweepComplete: wSnap?.sweep_complete ?? true,
            armourSweepComplete: aSnap?.sweep_complete ?? true,
            weaponPriorityWarm:
              preSummaryWarm && (!Number.isFinite(wFetchedMs) || nowMs - wFetchedMs > PRE_SUMMARY_STALE_MS),
            armourPriorityWarm:
              preSummaryWarm && (!Number.isFinite(aFetchedMs) || nowMs - aFetchedMs > PRE_SUMMARY_STALE_MS),
          };
        }),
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

  if (hitRateLimit || !budget.canSpend(10)) {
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
    const targetScopeKey = buildSpotlightScopeKey(
      nextPushTarget.jobId,
      nextPushTarget.slot,
      ruleOp,
      ruleThreshold,
    );
    // Fetch base_fingerprints ONLY for the single selected targetScopeKey (keeps V8 JSON parse minimal!)
    let existingFingerprints: Record<string, BaseFingerprintEntry> | null = null;
    if (budget.canSpend(1)) {
      const fpRes = await fetchJson<SpotlightSnapshotRow[]>(
        `${baseDb}/rest/v1/spotlight_snapshots?select=base_fingerprints&scope_key=eq.${encodeURIComponent(targetScopeKey)}&limit=1`,
        budget,
        { headers: dbHeaders },
      );
      if (fpRes.ok && fpRes.data?.[0]?.base_fingerprints) {
        existingFingerprints = fpRes.data[0].base_fingerprints;
      }
    }

    // Reserve 10 subrequests: snapshot upsert + history read + touch + benchmark read + locale + claim POST + Discord POST (incl. 429 retry) + mark sent / rollback + baseline seed + rule PATCH
    const scanRes = await scanSpotlightVariants({
      env,
      budget,
      job: nextPushTarget.jobId,
      slot: nextPushTarget.slot,
      statOp: ruleOp,
      statPct: ruleThreshold,
      ruleMaxPrice,
      existingFingerprints,
      reservedAfterScan: 10,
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
      // Persist full-market spotlight_snapshots cache + base_fingerprints + sweep status
      if (budget.canSpend(1)) {
        budget.consume(1);
        await fetch(`${baseDb}/rest/v1/spotlight_snapshots?on_conflict=scope_key`, {
          method: "POST",
          headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({
            scope_key: scanRes.scopeKey,
            payload: scanRes.response,
            fetched_at: scanRes.response.fetchedAt,
            base_fingerprints: scanRes.baseFingerprints,
            sweep_complete: scanRes.sweepComplete,
            dirty_remaining: scanRes.dirtyRemaining,
          }),
        }).catch(() => {});
      }

      const effectiveResponse = scanRes.response;
      const qualifiedVariants = effectiveResponse.variants.filter(
        (v) => ruleMaxPrice == null || v.minPrice <= ruleMaxPrice,
      );
      const webhookId = rule.webhook_id?.trim() || extractWebhookId(rule.webhook_url);

      // Candidate-scoped dedupe history lookup (avoids PostgREST 1,000-row cap + cross-job webhook_id dedupe)
      const historyMap = new Map<string, DiscordPushHistoryEntry>();
      let historyReadFailed: string | null = null;
      const seenVariantIds: string[] = [];

      if (qualifiedVariants.length > 0) {
        const allIds = qualifiedVariants.map((v) => v.variantId);
        for (let offset = 0; offset < allIds.length; offset += HISTORY_CHUNK_SIZE) {
          const chunk = allIds.slice(offset, offset + HISTORY_CHUNK_SIZE);
          const inList = chunk.map((id) => escapePostgrestInToken(id)).join(",");
          const scopeFilter = webhookId
            ? `or=(and(job_id.eq.${encodeURIComponent(nextPushTarget.jobId)},slot.eq.${encodeURIComponent(nextPushTarget.slot)}),webhook_id.eq.${encodeURIComponent(webhookId)})`
            : `job_id=eq.${encodeURIComponent(nextPushTarget.jobId)}&slot=eq.${encodeURIComponent(nextPushTarget.slot)}`;

          const histRes = await fetchJson<DiscordPushHistoryRow[]>(
            `${baseDb}/rest/v1/discord_push_history?select=variant_id,last_pushed_price,last_pushed_at&${scopeFilter}&variant_id=in.(${encodeURIComponent(inList)})`,
            budget,
            { headers: dbHeaders },
          );
          if (!histRes.ok) {
            historyReadFailed = `http_${histRes.status}`;
            break;
          }
          for (const h of histRes.data ?? []) {
            seenVariantIds.push(h.variant_id);
            const prev = historyMap.get(h.variant_id);
            if (!prev || h.last_pushed_price < prev.lastPushedPrice) {
              historyMap.set(h.variant_id, {
                variantId: h.variant_id,
                lastPushedPrice: h.last_pushed_price,
                lastPushedAt: h.last_pushed_at,
              });
            }
          }
        }
      }

      let jobErrorPatch: string | null | undefined = undefined;
      let disableJob = false;
      let markBaselineSeeded = false;

      if (!pushCfg.enabled) {
        // Real-time push disabled, but summary_enabled is true: snapshot refreshed without sending real-time alerts
        discordPush = { reason: "global_disabled" };
      } else if (historyReadFailed) {
        discordPush = {
          reason: "history_read_error",
          jobId: nextPushTarget.jobId,
          slot: nextPushTarget.slot,
          error: historyReadFailed,
        };
      } else {
        // Touch last_seen_at for still-listed history items (chunked <=15 to avoid HTTP 414)
        const uniqueSeen = [...new Set(seenVariantIds)];
        for (let offset = 0; offset < uniqueSeen.length && offset < HISTORY_CHUNK_SIZE * 3; offset += HISTORY_CHUNK_SIZE) {
          if (!budget.canSpend(1)) break;
          budget.consume(1);
          const touchChunk = uniqueSeen.slice(offset, offset + HISTORY_CHUNK_SIZE);
          const touchIn = touchChunk.map((id) => escapePostgrestInToken(id)).join(",");
          await fetch(
            `${baseDb}/rest/v1/discord_push_history?job_id=eq.${encodeURIComponent(nextPushTarget.jobId)}&slot=eq.${encodeURIComponent(nextPushTarget.slot)}&variant_id=in.(${encodeURIComponent(touchIn)})`,
            {
              method: "PATCH",
              headers: { ...dbHeaders, Prefer: "return=minimal" },
              body: JSON.stringify({ last_seen_at: nowIso }),
            },
          ).catch(() => {});
        }

        const pushOnPriceDrop = Boolean(pushCfg.push_on_price_drop ?? false);
        const minDropPct =
          typeof pushCfg.min_drop_pct === "number" && Number.isFinite(pushCfg.min_drop_pct)
            ? Math.max(1, Math.min(50, pushCfg.min_drop_pct)) / 100
            : 0.05;

        const deals = selectDealsToPush({
          variants: qualifiedVariants,
          historyByVariantId: historyMap,
          maxPrice: ruleMaxPrice,
          topN: pushCfg.top_n,
          cooldownMinutes: pushCfg.cooldown_minutes,
          nowMs,
          pushOnPriceDrop,
          minPriceDropPct: minDropPct,
        });

        const needsBaselineSeed = isWeapon
          ? rule.weapon_baseline_seeded === false
          : rule.armour_baseline_seeded === false;

        if (needsBaselineSeed && !scanRes.sweepComplete) {
          // Defer pushing during multi-tick initial sweep so we don't spam top_n * N waves
          discordPush = {
            reason: "baseline_seeded",
            jobId: nextPushTarget.jobId,
            slot: nextPushTarget.slot,
            candidates: 0,
          };
        } else if (effectiveResponse.variants.length === 0) {
          discordPush = {
            reason: "no_matching_variants",
            jobId: nextPushTarget.jobId,
            slot: nextPushTarget.slot,
            candidates: 0,
          };
          if (needsBaselineSeed && scanRes.sweepComplete) markBaselineSeeded = true;
        } else if (deals.length === 0) {
          discordPush = {
            reason: "all_deduped_or_filtered",
            jobId: nextPushTarget.jobId,
            slot: nextPushTarget.slot,
            candidates: 0,
          };
          if (needsBaselineSeed && scanRes.sweepComplete) markBaselineSeeded = true;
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

            // Claim-Before-Send: write claim_state='sending' to discord_push_history BEFORE calling Discord
            let claimOk = false;
            if (budget.canSpend(1)) {
              budget.consume(1);
              const claimRes = await fetch(
                `${baseDb}/rest/v1/discord_push_history?on_conflict=job_id,slot,variant_id`,
                {
                  method: "POST",
                  headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
                  body: JSON.stringify(
                    deals.map((d) => ({
                      job_id: nextPushTarget.jobId,
                      slot: nextPushTarget.slot,
                      variant_id: d.variant.variantId,
                      webhook_id: webhookId,
                      last_pushed_price: d.variant.minPrice,
                      last_pushed_at: nowIso,
                      last_seen_at: nowIso,
                      claim_state: "sending",
                    })),
                  ),
                },
              ).catch(() => null);
              claimOk = Boolean(claimRes?.ok);
            }

            if (!claimOk) {
              discordPush = {
                reason: "history_claim_error",
                jobId: nextPushTarget.jobId,
                slot: nextPushTarget.slot,
                candidates: deals.length,
                error: "claim_post_failed",
              };
            } else {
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
                  reason: needsBaselineSeed ? "baseline_seeded" : "pushed",
                  jobId: nextPushTarget.jobId,
                  slot: nextPushTarget.slot,
                  candidates: deals.length,
                  pushedItems: deals.map((d) => ({
                    name: resolveZhTwName(d.variant.nameKo),
                    price: d.variant.minPrice,
                    reason: d.reason,
                  })),
                };

                // Mark claimed rows as 'sent'
                if (budget.canSpend(1)) {
                  budget.consume(1);
                  const sentIn = deals
                    .map((d) => escapePostgrestInToken(d.variant.variantId))
                    .join(",");
                  await fetch(
                    `${baseDb}/rest/v1/discord_push_history?job_id=eq.${encodeURIComponent(nextPushTarget.jobId)}&slot=eq.${encodeURIComponent(nextPushTarget.slot)}&variant_id=in.(${encodeURIComponent(sentIn)})`,
                    {
                      method: "PATCH",
                      headers: { ...dbHeaders, Prefer: "return=minimal" },
                      body: JSON.stringify({ claim_state: "sent" }),
                    },
                  ).catch(() => {});
                }

                // Baseline Seeding: silently seed all remaining qualified variants; only mark seeded if POST succeeds
                if (needsBaselineSeed && scanRes.sweepComplete) {
                  const pushedSet = new Set(deals.map((d) => d.variant.variantId));
                  const toSeed = qualifiedVariants.filter(
                    (v) => !pushedSet.has(v.variantId) && !historyMap.has(v.variantId),
                  );
                  if (toSeed.length === 0) {
                    markBaselineSeeded = true;
                  } else if (budget.canSpend(1)) {
                    budget.consume(1);
                    const seedRes = await fetch(
                      `${baseDb}/rest/v1/discord_push_history?on_conflict=job_id,slot,variant_id`,
                      {
                        method: "POST",
                        headers: {
                          ...dbHeaders,
                          Prefer: "resolution=merge-duplicates,return=minimal",
                        },
                        body: JSON.stringify(
                          toSeed.map((v) => ({
                            job_id: nextPushTarget.jobId,
                            slot: nextPushTarget.slot,
                            variant_id: v.variantId,
                            webhook_id: webhookId,
                            last_pushed_price: v.minPrice,
                            last_pushed_at: nowIso,
                            last_seen_at: nowIso,
                            claim_state: "sent",
                          })),
                        ),
                      },
                    ).catch(() => null);
                    if (seedRes?.ok) {
                      markBaselineSeeded = true;
                    }
                  }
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

                // Rollback 'sending' claims on deterministic HTTP error (>= 400) so next tick can retry
                if (postRes.status >= 400) {
                  const newDealIds = deals
                    .filter((d) => d.reason === "new")
                    .map((d) => escapePostgrestInToken(d.variant.variantId));
                  if (newDealIds.length > 0 && budget.canSpend(1)) {
                    budget.consume(1);
                    await fetch(
                      `${baseDb}/rest/v1/discord_push_history?job_id=eq.${encodeURIComponent(nextPushTarget.jobId)}&slot=eq.${encodeURIComponent(nextPushTarget.slot)}&claim_state=eq.sending&variant_id=in.(${encodeURIComponent(newDealIds.join(","))})`,
                      {
                        method: "DELETE",
                        headers: { ...dbHeaders, Prefer: "return=minimal" },
                      },
                    ).catch(() => {});
                  }
                  const priceDropDeals = deals.filter(
                    (d) => d.reason === "price_drop" && d.previousPrice != null,
                  );
                  if (priceDropDeals.length > 0 && budget.canSpend(1)) {
                    budget.consume(1);
                    await fetch(
                      `${baseDb}/rest/v1/discord_push_history?on_conflict=job_id,slot,variant_id`,
                      {
                        method: "POST",
                        headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
                        body: JSON.stringify(
                          priceDropDeals.map((d) => ({
                            job_id: nextPushTarget.jobId,
                            slot: nextPushTarget.slot,
                            variant_id: d.variant.variantId,
                            webhook_id: webhookId,
                            last_pushed_price: d.previousPrice!,
                            last_seen_at: nowIso,
                            claim_state: "sent",
                          })),
                        ),
                      },
                    ).catch(() => {});
                  }
                }
              }
            }
          }
        }
      }

      // Advance rotation timestamp ONLY when sweepComplete === true (outside historyReadFailed guard to prevent starvation!)
      const rulePatch: Record<string, unknown> = {};
      if (scanRes.sweepComplete) {
        if (isWeapon) rulePatch.last_weapon_scanned_at = nowIso;
        else rulePatch.last_armour_scanned_at = nowIso;
      }
      if (markBaselineSeeded) {
        if (isWeapon) rulePatch.weapon_baseline_seeded = true;
        else rulePatch.armour_baseline_seeded = true;
      }
      if (jobErrorPatch !== undefined) rulePatch.last_error = jobErrorPatch;
      if (disableJob) rulePatch.enabled = false;

      if (Object.keys(rulePatch).length > 0 && budget.canSpend(1)) {
        budget.consume(1);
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
  "history_claim_error",
  "discord_error",
  "invalid_webhook",
  "watchlist_rate_limited",
  "budget_exhausted",
]);

export function resolveCronLogLevel(summary: CronSyncSummary): "info" | "warn" {
  if (
    summary.skippedReason ||
    summary.spotlight?.skipped ||
    (summary.discordPush && WARN_PUSH_REASONS.has(summary.discordPush.reason)) ||
    (summary.summaryDispatch &&
      (summary.summaryDispatch.jobsFailed > 0 ||
        (summary.summaryDispatch.skipped != null &&
          summary.summaryDispatch.skipped !== "already_claimed" &&
          summary.summaryDispatch.skipped !== "no_eligible_job")))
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
  async scheduled(event: ScheduledEvent, env: CronEnv, ctx: ExecutionContext): Promise<void> {
    const startedAt = Date.now();
    const now =
      typeof event?.scheduledTime === "number" && Number.isFinite(event.scheduledTime)
        ? new Date(event.scheduledTime)
        : new Date();
    ctx.waitUntil(
      runWatchlistSync(env, now)
        .then(async (summary) => {
          const ms = Date.now() - startedAt;
          const level = resolveCronLogLevel(summary);
          const eventName = summary.summaryDispatch ? "cron_summary" : "cron_sync";
          console.log(
            JSON.stringify({
              ts: new Date().toISOString(),
              level,
              event: eventName,
              ms,
              ...summary,
            }),
          );
          await persistCronLog(env, level, eventName, ms, summary as unknown as Record<string, unknown>);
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
