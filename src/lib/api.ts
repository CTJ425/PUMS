import {
  buildItemOptionExtraParams,
  buildTimeseriesExtraParams,
  normalizeExtra,
} from "../../shared/extraKeys.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
import { serializeOptionQuery, type SelectedOptionFilter } from "../../shared/optionCodes.ts";
import type {
  DiscordPushAdminState,
} from "../../shared/discordPush.ts";
import type {
  SpotlightJobId,
  SpotlightResponse,
  SpotlightSlot,
  SpotlightStatOp,
} from "../../shared/spotlight.ts";
import type {
  BenchmarkEntry,
  BenchmarksResponse,
  CategoriesResponse,
  ExtraRecord,
  GameInfoItemsFile,
  GroupedItem,
  MarketStatus,
  NameLocaleDictionary,
  PagedResponse,
  PriceSnapshotSummary,
  SellerListing,
  TimeseriesResponse,
  UpstreamEnvelope,
  WatchlistItem,
} from "../../shared/types.ts";

const WATCHLIST_KEY_STORAGE = "pums:watchlist_write_key";

export function getStoredWatchlistKey(): string {
  try {
    return localStorage.getItem(WATCHLIST_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function setStoredWatchlistKey(key: string): void {
  try {
    if (key.trim()) {
      localStorage.setItem(WATCHLIST_KEY_STORAGE, key.trim());
    } else {
      localStorage.removeItem(WATCHLIST_KEY_STORAGE);
    }
  } catch {
    // Ignore storage errors
  }
}

function formatProxyErrorMessage(
  errObj: { error?: string; reason?: string; upstreamStatus?: number } | null,
  httpStatus: number,
): string {
  const reason = errObj?.reason;
  const upstreamStatus = errObj?.upstreamStatus ?? httpStatus;
  switch (reason) {
    case "timeout":
      return "上游交易所查詢逾時（超過 12 秒），建議縮小至單一裝備部位或稍後重試。";
    case "circuit_open":
      return "上游交易所冷卻中（剛觸發限流），請約 15 秒後再點擊重試。";
    case "rate_limited":
      return "官方交易所查詢較頻繁（429），請稍候幾秒後重試。";
    case "waf_blocked":
      return "上游交易所暫時封鎖雲端節點（403），請稍候重試或啟用 CF Tunnel Relay。";
    case "bad_request":
      return "查詢條件不被上游接受（400），請調整篩選條件後重試。";
    case "upstream_error":
      return `官方交易所暫時忙碌或無回應（HTTP ${upstreamStatus}），請稍後重試。`;
    default:
      return errObj?.error ?? `HTTP ${httpStatus}`;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    const message =
      !res.ok && res.status >= 500
        ? `伺服器暫時無法回應（HTTP ${res.status}，非預期回應格式），請稍後再試。`
        : `HTTP ${res.status}: invalid JSON response`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  if (!res.ok) {
    const errObj = parsed as { error?: string; reason?: string; upstreamStatus?: number } | null;
    const err = new Error(formatProxyErrorMessage(errObj, res.status)) as Error & {
      status?: number;
      reason?: string;
      upstreamStatus?: number;
    };
    err.status = res.status;
    err.reason = errObj?.reason;
    err.upstreamStatus = errObj?.upstreamStatus;
    throw err;
  }
  return parsed as T;
}

async function fetchMarketEnvelope<T>(url: string, signal?: AbortSignal): Promise<T> {
  const env = await fetchJson<UpstreamEnvelope<T>>(url, signal ? { signal } : undefined);
  if (env.code !== "SUCCESS") {
    throw new Error(env.message || "Upstream market error");
  }
  return env.data;
}

export async function fetchMarketStatus(): Promise<MarketStatus> {
  return fetchMarketEnvelope<MarketStatus>("/api/market/status");
}

export async function fetchCategories(): Promise<CategoriesResponse> {
  return fetchMarketEnvelope<CategoriesResponse>("/api/market/categories");
}

export interface GroupedSearchParams {
  itemCategory?: string;
  itemMainType?: string;
  itemSubType?: string;
  itemName?: string;
  job?: string;
  cursor?: string;
  size?: number;
  options?: SelectedOptionFilter[];
}

export async function fetchGroupedItems(
  params: GroupedSearchParams,
  signal?: AbortSignal,
): Promise<PagedResponse<GroupedItem>> {
  const qs = new URLSearchParams();
  if (params.itemCategory) qs.set("itemCategory", params.itemCategory);
  if (params.itemMainType) qs.set("itemMainType", params.itemMainType);
  if (params.itemSubType) qs.set("itemSubType", params.itemSubType);
  if (params.itemName) qs.set("itemName", params.itemName);
  if (params.job) qs.set("job", params.job);
  if (params.cursor) qs.set("cursor", params.cursor);
  qs.set("size", String(params.size ?? 20));
  const optionQuery = params.options ? serializeOptionQuery(params.options) : undefined;
  if (optionQuery) qs.set("option", optionQuery);
  return fetchMarketEnvelope<PagedResponse<GroupedItem>>(
    `/api/market/items/grouped?${qs.toString()}`,
    signal,
  );
}

export async function fetchGroupedItemOptions(
  params: {
    itemCode: string;
    itemMainType?: string;
    itemSubType?: string | null;
    cursor?: string;
    size?: number;
    options?: SelectedOptionFilter[];
  },
  signal?: AbortSignal,
): Promise<PagedResponse<GroupedItem>> {
  const qs = new URLSearchParams({
    itemCode: params.itemCode,
    size: String(params.size ?? 100),
  });
  if (params.itemMainType) qs.set("itemMainType", params.itemMainType);
  if (params.itemSubType) qs.set("itemSubType", params.itemSubType);
  if (params.cursor) qs.set("cursor", params.cursor);
  const optionQuery = params.options ? serializeOptionQuery(params.options) : undefined;
  if (optionQuery) qs.set("option", optionQuery);
  return fetchMarketEnvelope<PagedResponse<GroupedItem>>(
    `/api/market/items/grouped/options?${qs.toString()}`,
    signal,
  );
}

export async function fetchSellerListings(
  params: {
    itemCode?: string;
    itemMainType?: string;
    itemSubType?: string | null;
    itemName?: string;
    status?: string;
    sort?: "PRICE_ASC" | "PRICE_DESC";
    cursor?: string;
    size?: number;
    extra?: ExtraRecord | null;
  },
  signal?: AbortSignal,
): Promise<PagedResponse<SellerListing>> {
  const qs = new URLSearchParams({
    status: params.status ?? "LISTED",
    sort: params.sort ?? "PRICE_ASC",
    size: String(params.size ?? 20),
  });
  if (params.itemCode) qs.set("itemCode", params.itemCode);
  if (params.itemMainType) qs.set("itemMainType", params.itemMainType);
  if (params.itemSubType) qs.set("itemSubType", params.itemSubType);
  if (params.itemName) qs.set("itemName", params.itemName);
  if (params.cursor) qs.set("cursor", params.cursor);

  const norm = normalizeExtra(params.extra);
  for (const [k, v] of Object.entries(buildItemOptionExtraParams(norm))) {
    qs.set(k, v);
  }
  return fetchMarketEnvelope<PagedResponse<SellerListing>>(
    `/api/market/items/itemOption?${qs.toString()}`,
    signal,
  );
}

export async function fetchTimeseriesStats(
  params: {
    itemCode: string;
    itemMainType?: string;
    itemSubType?: string | null;
    days?: 7 | 30 | 90;
    extra?: ExtraRecord | null;
  },
  signal?: AbortSignal,
): Promise<TimeseriesResponse> {
  const qs = new URLSearchParams({
    itemCode: params.itemCode,
    days: String(params.days ?? 7),
  });
  if (params.itemMainType) qs.set("itemMainType", params.itemMainType);
  if (params.itemSubType) qs.set("itemSubType", params.itemSubType);

  const norm = normalizeExtra(params.extra);
  for (const [k, v] of Object.entries(buildTimeseriesExtraParams(norm))) {
    qs.set(k, v);
  }
  return fetchMarketEnvelope<TimeseriesResponse>(
    `/api/market/items/stats/timeseries?${qs.toString()}`,
    signal,
  );
}

export async function fetchNameLocaleDict(): Promise<NameLocaleDictionary> {
  return fetchJson<NameLocaleDictionary>("/api/dict/name-locale");
}

export async function fetchGameInfoItems(): Promise<GameInfoItemsFile> {
  return fetchJson<GameInfoItemsFile>("/api/dict/items");
}

export async function fetchWatchlist(): Promise<{
  configured: boolean;
  items: WatchlistItem[];
}> {
  return fetchJson("/api/watchlist");
}

export interface AdminAuthStatus {
  configured: boolean;
  authenticated: boolean;
  username: string | null;
}

export interface ApiMetricsSummary {
  total_events: number;
  api_events: number;
  cron_runs: number;
  error_count: number;
  rate_limit_count: number;
  avg_ms: number;
  p95_ms: number;
  relay_count: number;
}

export interface ApiRouteMetric {
  route: string;
  count: number;
  avg_ms: number;
  max_ms: number;
  errors: number;
}

export interface ApiLogEntry {
  id: number;
  ts: string;
  source: "pages" | "cron";
  level: "info" | "warn" | "error";
  event: string;
  route: string | null;
  status: number | null;
  cache: string | null;
  via_relay: boolean | null;
  ms: number | null;
  detail: Record<string, unknown> | null;
}

export interface ApiHourlyBucket {
  hour: string;
  total: number;
  api_count: number;
  errors: number;
  avg_ms: number;
}

export interface ApiLevelBreakdown {
  info: number;
  warn: number;
  error: number;
}

export interface AdminMetricsResponse {
  summary: ApiMetricsSummary;
  byRoute: ApiRouteMetric[];
  hourly: ApiHourlyBucket[];
  byLevel: ApiLevelBreakdown;
  logs: ApiLogEntry[];
  pushLogs?: ApiLogEntry[];
}

export async function fetchAdminMe(): Promise<AdminAuthStatus> {
  return fetchJson("/api/admin/me");
}

export async function adminLogin(
  username: string,
  password: string,
  rememberMe = true,
): Promise<{ ok: boolean; username: string }> {
  return fetchJson("/api/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, rememberMe }),
  });
}

export async function adminLogout(): Promise<void> {
  await fetchJson("/api/admin/logout", { method: "POST" });
}

export async function fetchAdminMetrics(filters?: {
  level?: string;
  event?: string;
}): Promise<AdminMetricsResponse> {
  const qs = new URLSearchParams();
  if (filters?.level) qs.set("level", filters.level);
  if (filters?.event) qs.set("event", filters.event);
  const query = qs.toString();
  return fetchJson(`/api/admin/metrics${query ? `?${query}` : ""}`);
}

export async function fetchDiscordPushAdminState(): Promise<DiscordPushAdminState> {
  return fetchJson("/api/admin/discord-push");
}

export interface SaveDiscordPushPayload {
  config: {
    enabled: boolean;
    cooldownMinutes: number;
    topN: number;
    pushOnPriceDrop: boolean;
    minDropPct: number;
    summaryEnabled: boolean;
    summaryHoursTw: number[];
    summaryReplacePrevious: boolean;
    summaryTopN?: 5 | 10;
  };
  jobs: Array<{
    jobId: SpotlightJobId;
    enabled: boolean;
    webhookUrl?: string;
    clearWebhook?: boolean;
    pushWeapon: boolean;
    weaponOp: SpotlightStatOp;
    weaponThreshold: number;
    weaponMaxPrice: number | null;
    pushArmour: boolean;
    armourOp: SpotlightStatOp;
    armourThreshold: number;
    armourMaxPrice: number | null;
  }>;
}

export async function saveDiscordPushAdminState(
  payload: SaveDiscordPushPayload,
): Promise<DiscordPushAdminState> {
  return fetchJson("/api/admin/discord-push", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function testDiscordPushJob(
  jobId: SpotlightJobId,
  mode: "alert" | "summary" = "alert",
): Promise<{ ok: boolean; sentAt: string }> {
  return fetchJson("/api/admin/discord-push/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId, mode }),
  });
}

export async function fetchWatchlistHistory(
  watchlistId: string,
  days: 7 | 30 = 7,
): Promise<{ item_key: string; days: number; snapshots: PriceSnapshotSummary[] }> {
  return fetchJson(`/api/watchlist/${encodeURIComponent(watchlistId)}/history?days=${days}`);
}

export async function addWatchlistItem(payload: {
  item_code: string;
  item_main_type: string;
  item_sub_type: string | null;
  item_name_ko: string;
  item_name_zhtw: string | null;
  extra_filter: Record<string, string>;
  target_price: number | null;
}): Promise<{ item: WatchlistItem }> {
  return fetchJson("/api/watchlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function updateWatchlistItem(
  id: string,
  patch: { target_price?: number | null; is_active?: boolean },
): Promise<{ item: WatchlistItem }> {
  return fetchJson(`/api/watchlist/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteWatchlistItem(id: string): Promise<void> {
  await fetchJson(`/api/watchlist/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function fetchJobSpotlight(
  job: SpotlightJobId,
  slot: SpotlightSlot,
  statOp: SpotlightStatOp = "gte",
  statPct = 15,
  signal?: AbortSignal,
): Promise<SpotlightResponse> {
  const qs = new URLSearchParams({
    job,
    slot,
    statOp,
    statPct: String(statPct),
  });
  return fetchJson<SpotlightResponse>(
    `/api/market/spotlight?${qs.toString()}`,
    signal ? { signal } : undefined,
  );
}

export async function fetchMarketBenchmarks(
  items: ReadonlyArray<{
    itemCode: string;
    itemMainType: string;
    itemSubType?: string | null;
    extra?: Record<string, unknown> | null;
  }>,
  signal?: AbortSignal,
): Promise<Record<string, BenchmarkEntry>> {
  if (items.length === 0) return {};
  const payload = items.map((it) => ({
    itemMainType: it.itemMainType,
    itemSubType: it.itemSubType ?? null,
    itemCode: it.itemCode,
    extra: normalizeExtra(it.extra ?? undefined),
  }));
  const res = await fetchJson<BenchmarksResponse>("/api/market/benchmarks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: payload }),
    ...(signal ? { signal } : {}),
  });
  // Re-index server map cleanly if needed, preserving canonical keys
  const out: Record<string, BenchmarkEntry> = {};
  for (const it of payload) {
    const key = canonicalizeItemKey(it.itemMainType, it.itemSubType, it.itemCode, it.extra);
    const entry = res.benchmarks?.[key];
    if (entry) out[key] = entry;
  }
  return out;
}
