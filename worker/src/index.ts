import {
  decryptSecret,
  evaluatePriceAlertDecision,
} from "../../shared/discord.ts";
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
  buildSpotlightScopeKey,
  defaultSpotlightThreshold,
  evaluateSpotlightVariant,
  matchesJobRequirement,
  type SpotlightJobId,
  type SpotlightResponse,
  type SpotlightSlot,
  type SpotlightVariant,
} from "../../shared/spotlight.ts";
import type {
  GroupedItem,
  MarketStatus,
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
  /** Optional dedicated 32+ char key for decrypting Discord Webhook URLs (falls back to DISCORD_SESSION_SECRET) */
  WEBHOOK_ENCRYPTION_KEY?: string;
  /** Same 32+ char secret as Pages DISCORD_SESSION_SECRET to decrypt per-user Discord Webhook URLs */
  DISCORD_SESSION_SECRET?: string;
  /** Optional public URL of the PUMS web app (e.g. https://pums.pages.dev) for Discord Embed links/icons */
  PUBLIC_APP_URL?: string;
}

const UPSTREAM_HOST = "https://rebirth-maple.com";
const UPSTREAM_BASE = `${UPSTREAM_HOST}/api/marketplace`;
const UPSTREAM_UA = "PUMS-Market-Companion/1.0";
const MAX_ITEMS_PER_RUN = 20;
const REQUEST_SPACING_MS = 400;
const RETENTION_DAYS = 30;
const BENCHMARK_CACHE_RETENTION_DAYS = 7;

const SPOTLIGHT_PRESETS: ReadonlyArray<{ job: SpotlightJobId; slot: SpotlightSlot }> =
  SPOTLIGHT_JOB_ORDER.flatMap((job) => [
    { job, slot: "weapon" as const },
    { job, slot: "armour_accessory" as const },
  ]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function fetchJson<T>(
  url: string,
  init?: RequestInit,
  env?: CronEnv,
): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
}> {
  const relayBase = env?.UPSTREAM_RELAY_URL?.trim().replace(/\/+$/, "");
  if (relayBase && url.startsWith(UPSTREAM_HOST)) {
    const relayUrl = `${relayBase}${url.slice(UPSTREAM_HOST.length)}`;
    const relayHeaders = new Headers(init?.headers);
    const secret = env?.UPSTREAM_RELAY_SECRET?.trim();
    if (secret) relayHeaders.set("X-Relay-Secret", secret);
    try {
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
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, status: 502, data: null };
  }
  if (!res.ok) return { ok: false, status: res.status, data: null };
  try {
    return { ok: true, status: res.status, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: 502, data: null };
  }
}

function supabaseHeaders(env: CronEnv): Record<string, string> {
  const key = (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
  };
  if (!key.startsWith("sb_")) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

/**
 * Pre-warm 1 default Spotlight preset per 5-minute run into Supabase `spotlight_snapshots`
 * so interactive Spotlight views read from DB in <50ms with 0 upstream fan-out.
 */
async function prewarmOneSpotlightPreset(
  env: CronEnv,
  now: Date,
): Promise<{ scopeKey: string; matches: number; skipped?: string }> {
  const slotIndex = Math.floor(now.getTime() / (5 * 60 * 1000)) % SPOTLIGHT_PRESETS.length;
  const preset = SPOTLIGHT_PRESETS[slotIndex];
  const { job, slot } = preset;
  const statOp = "gte" as const;
  const statPct = defaultSpotlightThreshold(job, slot);
  const scopeKey = buildSpotlightScopeKey(job, slot, statOp, statPct);

  const queries: Array<{ itemCategory: string; option: string }> =
    slot === "weapon"
      ? [
          {
            itemCategory: "EQUIPMENT_WEAPON",
            option: `${job === "magician" ? "20112" : "20011"}:${statPct}:,20301:2:3`,
          },
        ]
      : ["EQUIPMENT_ARMOUR", "EQUIPMENT_ACCESSORY"].flatMap((itemCategory) =>
          SPOTLIGHT_JOBS[job].stats.map((stat) => ({
            itemCategory,
            option: `${stat.optionCode}:${statPct}:`,
          })),
        );

  const candidateMap = new Map<string, { base: GroupedItem; options: Set<string> }>();
  let groupedSucceeded = 0;

  for (let i = 0; i < queries.length; i++) {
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
      { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
      env,
    );
    if (res.status === 403 || res.status === 429 || res.status === 503) {
      return { scopeKey, matches: 0, skipped: `rate_limited_${res.status}` };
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
    return { scopeKey, matches: 0, skipped: "grouped_all_failed" };
  }

  const sortedCandidates = [...candidateMap.values()].sort(
    (a, b) => a.base.minPrice - b.base.minPrice,
  );
  const maxCandidates = job === "magician" && slot === "weapon" ? 12 : 10;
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
      { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
      env,
    );
    if (res.status === 403 || res.status === 429 || res.status === 503) {
      return { scopeKey, matches: 0, skipped: `options_rate_limited_${res.status}` };
    }
    if (!res.ok || res.data?.code !== "SUCCESS") {
      transientFailures += 1;
      if (transientFailures > 1) {
        return { scopeKey, matches: 0, skipped: `options_aborted_${res.status}` };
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
  const payload: SpotlightResponse = {
    job,
    slot,
    statOp,
    statPct,
    fetchedAt,
    totalMatches: variants.length,
    truncated: sortedCandidates.length > maxCandidates,
    candidatesScanned: picked.length,
    variants,
  };

  const baseDb = env.SUPABASE_URL.trim().replace(/\/+$/, "");
  const upsertRes = await fetch(`${baseDb}/rest/v1/spotlight_snapshots?on_conflict=scope_key`, {
    method: "POST",
    headers: { ...supabaseHeaders(env), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ scope_key: scopeKey, payload, fetched_at: fetchedAt }),
  });
  if (!upsertRes.ok) {
    const errBody = await upsertRes.text().catch(() => "");
    console.error(`[cron] spotlight upsert failed (${upsertRes.status}): ${errBody.slice(0, 300)}`);
    return { scopeKey, matches: variants.length, skipped: `db_upsert_${upsertRes.status}` };
  }
  return { scopeKey, matches: variants.length };
}

interface DiscordWebhookSecretRow {
  owner_discord_id: string;
  webhook_url_enc: string;
  enabled: boolean;
  verified_at: string | null;
}

interface PendingAlert {
  item: WatchlistItem;
  minPrice: number;
  onSaleCount: number;
  hasMore: boolean;
}

function formatMesoZh(val: number): string {
  if (val >= 1e8) return `${(val / 1e8).toFixed(2).replace(/\.?0+$/, "")} 億`;
  if (val >= 1e4) return `${(val / 1e4).toFixed(1).replace(/\.0$/, "")} 萬`;
  return val.toLocaleString("en-US");
}

function escapePostgrestInToken(val: string): string {
  return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function dispatchDiscordAlerts(
  env: CronEnv,
  baseDb: string,
  dbHeaders: Record<string, string>,
  alertsByOwner: Map<string, PendingAlert[]>,
  nowIso: string,
): Promise<{ webhooksSent: number; alertsDelivered: number }> {
  const secret = env.WEBHOOK_ENCRYPTION_KEY?.trim() || env.DISCORD_SESSION_SECRET?.trim();
  if (!secret || alertsByOwner.size === 0) {
    return { webhooksSent: 0, alertsDelivered: 0 };
  }

  const ownerIds = [...alertsByOwner.keys()].filter((id) => id && id !== "legacy");
  if (ownerIds.length === 0) {
    return { webhooksSent: 0, alertsDelivered: 0 };
  }

  const inFilter = ownerIds.map(escapePostgrestInToken).join(",");
  const whRes = await fetchJson<DiscordWebhookSecretRow[]>(
    `${baseDb}/rest/v1/discord_webhooks?select=owner_discord_id,webhook_url_enc,enabled,verified_at&owner_discord_id=in.(${encodeURIComponent(inFilter)})&enabled=eq.true&verified_at=not.is.null`,
    { headers: dbHeaders },
  );
  if (!whRes.ok || !whRes.data || whRes.data.length === 0) {
    return { webhooksSent: 0, alertsDelivered: 0 };
  }

  const publicUrl = env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "") || "";
  let webhooksSent = 0;
  let alertsDelivered = 0;
  const deliveredRowsToUpdate: Record<string, unknown>[] = [];
  const maxWebhooksPerTick = 5;

  for (const row of whRes.data.slice(0, maxWebhooksPerTick)) {
    const ownerAlerts = alertsByOwner.get(row.owner_discord_id);
    if (!ownerAlerts || ownerAlerts.length === 0) continue;

    const webhookUrl = await decryptSecret(row.webhook_url_enc, secret);
    if (!webhookUrl) continue;

    const batch = ownerAlerts.slice(0, 10);
    const embeds = batch.map(({ item, minPrice, onSaleCount, hasMore }) => {
      const displayName = item.item_name_zhtw || item.item_name_ko;
      const target = item.target_price ?? minPrice;
      const pot = decodePotentials(item.extra_filter);
      const potText =
        pot && pot.lines.length > 0
          ? `${pot.gradeLabel ? `[${pot.gradeLabel}] ` : ""}${pot.lines.join(" / ")}`
          : null;

      const fields = [
        { name: "目前最低價", value: `**${formatMesoZh(minPrice)}** (${minPrice.toLocaleString("en-US")})`, inline: true },
        { name: "目標提醒價", value: `≤ ${formatMesoZh(target)}`, inline: true },
        { name: "在售件數", value: `${onSaleCount}${hasMore ? "+" : ""} 件`, inline: true },
      ];
      if (potText) {
        fields.push({ name: "追蹤潛能", value: potText, inline: false });
      }

      const fileParam = encodeURIComponent(`${item.item_name_ko}.png`);
      const embed: Record<string, unknown> = {
        title: `🔔 低價達標：${displayName}`,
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

    const sendOnce = () =>
      fetch(webhookUrl, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "PUMS 交易所低價提醒",
          embeds,
        }),
        signal: AbortSignal.timeout(8000),
      });

    let res: Response;
    try {
      res = await sendOnce();
      if (res.status === 429) {
        const retryAfterSec = Number(res.headers.get("Retry-After") ?? "0");
        if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 2) {
          await sleep(Math.ceil(retryAfterSec * 1000));
          res = await sendOnce();
        }
      }
    } catch {
      continue;
    }

    if (res.status === 401 || res.status === 404) {
      await fetch(
        `${baseDb}/rest/v1/discord_webhooks?owner_discord_id=eq.${encodeURIComponent(row.owner_discord_id)}`,
        {
          method: "PATCH",
          headers: dbHeaders,
          body: JSON.stringify({ enabled: false, invalid_reason: `discord_http_${res.status}` }),
        },
      ).catch(() => {});
      continue;
    }

    if (res.ok) {
      webhooksSent += 1;
      alertsDelivered += batch.length;
      for (const alerted of batch) {
        deliveredRowsToUpdate.push({
          id: alerted.item.id,
          owner_discord_id: alerted.item.owner_discord_id ?? "legacy",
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
        });
      }
    }
  }

  // Single bulk upsert for all delivered alerts (1 subrequest total instead of N per-item PATCHes)
  if (deliveredRowsToUpdate.length > 0) {
    const bulkRes = await fetch(`${baseDb}/rest/v1/watchlist_items?on_conflict=id`, {
      method: "POST",
      headers: { ...dbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(deliveredRowsToUpdate),
    });
    if (!bulkRes.ok) {
      console.error(
        `[cron] Failed to persist alert state (${bulkRes.status}): ${await bulkRes.text().catch(() => "")}`,
      );
    }
  }

  return { webhooksSent, alertsDelivered };
}

export async function runWatchlistSync(env: CronEnv, now = new Date()): Promise<{
  skippedReason?: string;
  attempted: number;
  written: number;
  pruned: boolean;
  alertsDelivered?: number;
  spotlight?: { scopeKey: string; matches: number; skipped?: string };
}> {
  const supabaseUrl = env.SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }

  const baseDb = supabaseUrl.replace(/\/+$/, "");
  const dbHeaders = supabaseHeaders(env);

  // Daily retention cleanup at 00:00–00:09 UTC (runs even if market is closed or watchlist empty)
  let pruned = false;
  if (now.getUTCHours() === 0 && now.getUTCMinutes() < 10) {
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86400 * 1000).toISOString();
    const pruneRes = await fetch(
      `${baseDb}/rest/v1/price_snapshots?captured_at=lt.${encodeURIComponent(cutoff)}`,
      { method: "DELETE", headers: dbHeaders },
    );
    if (!pruneRes.ok) {
      console.error(`[cron] Retention DELETE failed (${pruneRes.status}): ${await pruneRes.text()}`);
    } else {
      pruned = true;
    }

    // Also prune stale benchmark_cache rows (> 7 days)
    const benchCutoff = new Date(
      now.getTime() - BENCHMARK_CACHE_RETENTION_DAYS * 86400 * 1000,
    ).toISOString();
    await fetch(
      `${baseDb}/rest/v1/benchmark_cache?updated_at=lt.${encodeURIComponent(benchCutoff)}`,
      { method: "DELETE", headers: dbHeaders },
    ).catch(() => {});
  }

  // 1. Check upstream market maintenance status (1 subrequest)
  const statusRes = await fetchJson<UpstreamEnvelope<MarketStatus>>(
    `${UPSTREAM_BASE}/status`,
    { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
    env,
  );
  if (!statusRes.ok || statusRes.data?.code !== "SUCCESS") {
    return { skippedReason: `status_error_${statusRes.status}`, attempted: 0, written: 0, pruned };
  }
  if (statusRes.data.data.closed) {
    return { skippedReason: "market_closed", attempted: 0, written: 0, pruned };
  }

  // 2. Bulk read active watchlist items ordered by oldest sync, deduplicating by item_key across users (1 subrequest)
  const wlRes = await fetchJson<WatchlistItem[]>(
    `${baseDb}/rest/v1/watchlist_items?select=*&is_active=eq.true&order=last_synced_at.asc.nullsfirst&limit=${MAX_ITEMS_PER_RUN * 3}`,
    { headers: dbHeaders },
  );
  if (!wlRes.ok) {
    return { skippedReason: `watchlist_read_error_${wlRes.status}`, attempted: 0, written: 0, pruned };
  }
  const rawItems = wlRes.data ?? [];
  const itemsByKey = new Map<string, WatchlistItem[]>();
  for (const item of rawItems) {
    const group = itemsByKey.get(item.item_key);
    if (group) {
      group.push(item);
    } else if (itemsByKey.size < MAX_ITEMS_PER_RUN) {
      itemsByKey.set(item.item_key, [item]);
    }
  }
  const uniqueGroups = [...itemsByKey.values()];
  const bucketTs = floor5MinBucket(now);
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const snapshotsToInsert: Record<string, unknown>[] = [];
  const syncedIds: string[] = [];
  const rearmIds: string[] = [];
  const alertsByOwner = new Map<string, PendingAlert[]>();
  let hitRateLimit = false;

  // 3. Poll /itemOption (PRICE_ASC) once per unique item_key with 400ms spacing (<= 20 subrequests)
  for (let idx = 0; idx < uniqueGroups.length; idx++) {
    const group = uniqueGroups[idx];
    const item = group[0];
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
      { headers: { Accept: "application/json", "User-Agent": UPSTREAM_UA } },
      env,
    );

    if (listRes.status === 403 || listRes.status === 429 || listRes.status === 503) {
      console.warn(`[cron] Stopping early on upstream status ${listRes.status}`);
      hitRateLimit = true;
      break;
    }
    if (!listRes.ok || listRes.data?.code !== "SUCCESS") {
      if (listRes.status >= 200 && listRes.status < 500) {
        for (const row of group) syncedIds.push(row.id);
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

    for (const row of group) {
      syncedIds.push(row.id);
      const decision = evaluatePriceAlertDecision({
        minPrice: lowest ? lowest.price : null,
        targetPrice: row.target_price,
        lastAlertedAt: row.last_alerted_at ?? null,
        lastAlertedPrice: row.last_alerted_price ?? null,
        nowMs,
      });
      if (decision === "trigger" && lowest && row.owner_discord_id) {
        const list = alertsByOwner.get(row.owner_discord_id) ?? [];
        list.push({
          item: row,
          minPrice: lowest.price,
          onSaleCount: filtered.length,
          hasMore,
        });
        alertsByOwner.set(row.owner_discord_id, list);
      } else if (decision === "rearm") {
        rearmIds.push(row.id);
      }
    }
  }

  // 4. Bulk insert snapshots atomically ignoring duplicate buckets (1 subrequest)
  if (snapshotsToInsert.length > 0) {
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

  // 5. Bulk update last_synced_at (1 subrequest) and re-arm recovered alerts (<= 1 subrequest)
  if (syncedIds.length > 0) {
    const idList = syncedIds.join(",");
    const patchRes = await fetch(`${baseDb}/rest/v1/watchlist_items?id=in.(${idList})`, {
      method: "PATCH",
      headers: dbHeaders,
      body: JSON.stringify({ last_synced_at: nowIso }),
    });
    if (!patchRes.ok) {
      console.error(`[cron] Watchlist PATCH failed (${patchRes.status}): ${await patchRes.text()}`);
    }
  }
  if (rearmIds.length > 0) {
    await fetch(`${baseDb}/rest/v1/watchlist_items?id=in.(${rearmIds.join(",")})`, {
      method: "PATCH",
      headers: dbHeaders,
      body: JSON.stringify({ last_alerted_price: null }),
    }).catch(() => {});
  }

  // 6. Dispatch batched Discord Webhook alerts for triggered watchlist items
  const alertResult = await dispatchDiscordAlerts(env, baseDb, dbHeaders, alertsByOwner, nowIso);

  // 7. Pre-warm 1 rotating Spotlight preset if upstream wasn't rate-limited and subrequest budget allows
  let spotlight: { scopeKey: string; matches: number; skipped?: string } | undefined;
  if (!hitRateLimit && uniqueGroups.length <= 10 && alertResult.webhooksSent === 0) {
    spotlight = await prewarmOneSpotlightPreset(env, now).catch((err) => ({
      scopeKey: "unknown",
      matches: 0,
      skipped: err instanceof Error ? err.message : "error",
    }));
  }

  return {
    attempted: uniqueGroups.length,
    written: snapshotsToInsert.length,
    pruned,
    alertsDelivered: alertResult.alertsDelivered,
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
