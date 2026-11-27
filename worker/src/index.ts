import {
  buildItemOptionExtraParams,
  matchesTargetExtra,
  normalizeExtra,
} from "../../shared/extraKeys.ts";
import { floor5MinBucket } from "../../shared/itemKey.ts";
import type {
  MarketStatus,
  PagedResponse,
  SellerListing,
  UpstreamEnvelope,
  WatchlistItem,
} from "../../shared/types.ts";

export interface CronEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
}

const UPSTREAM_BASE = "https://rebirth-maple.com/api/marketplace";
const MAX_ITEMS_PER_RUN = 20;
const REQUEST_SPACING_MS = 400;
const RETENTION_DAYS = 30;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
}> {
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
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
  };
}

export async function runWatchlistSync(env: CronEnv, now = new Date()): Promise<{
  skippedReason?: string;
  attempted: number;
  written: number;
  pruned: boolean;
}> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }

  const baseDb = env.SUPABASE_URL.replace(/\/+$/, "");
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
  }

  // 1. Check upstream market maintenance status (1 subrequest)
  const statusRes = await fetchJson<UpstreamEnvelope<MarketStatus>>(
    `${UPSTREAM_BASE}/status`,
    { headers: { Accept: "application/json", "User-Agent": "PUMS-Cron/1.0" } },
  );
  if (!statusRes.ok || statusRes.data?.code !== "SUCCESS") {
    return { skippedReason: `status_error_${statusRes.status}`, attempted: 0, written: 0, pruned };
  }
  if (statusRes.data.data.closed) {
    return { skippedReason: "market_closed", attempted: 0, written: 0, pruned };
  }

  // 2. Bulk read <= 20 oldest-synced active watchlist items (1 subrequest)
  const wlRes = await fetchJson<WatchlistItem[]>(
    `${baseDb}/rest/v1/watchlist_items?select=*&is_active=eq.true&order=last_synced_at.asc.nullsfirst&limit=${MAX_ITEMS_PER_RUN}`,
    { headers: dbHeaders },
  );
  if (!wlRes.ok) {
    return { skippedReason: `watchlist_read_error_${wlRes.status}`, attempted: 0, written: 0, pruned };
  }
  const items = wlRes.data ?? [];
  if (items.length === 0) {
    return { skippedReason: "no_watchlist_items", attempted: 0, written: 0, pruned };
  }

  const bucketTs = floor5MinBucket(now);
  const snapshotsToInsert: Record<string, unknown>[] = [];
  const syncedIds: string[] = [];

  // 3. Poll /itemOption (PRICE_ASC) for each item with 400ms spacing (<= 20 subrequests)
  for (let idx = 0; idx < items.length; idx++) {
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
      { headers: { Accept: "application/json", "User-Agent": "PUMS-Cron/1.0" } },
    );

    // Circuit breaker on WAF block, rate limit, or maintenance overload
    if (listRes.status === 403 || listRes.status === 429 || listRes.status === 503) {
      console.warn(`[cron] Stopping early on upstream status ${listRes.status}`);
      break;
    }
    if (!listRes.ok || listRes.data?.code !== "SUCCESS") {
      // Advance deterministic 4xx / non-SUCCESS application errors so stale entries don't starve later items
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

    snapshotsToInsert.push({
      item_key: item.item_key,
      bucket_ts: bucketTs,
      on_sale_count: filtered.length,
      has_more_listings: Boolean(listRes.data.data.hasNext),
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
      captured_at: now.toISOString(),
    });
    syncedIds.push(item.id);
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

  // 5. Bulk update last_synced_at (1 subrequest)
  if (syncedIds.length > 0) {
    const idList = syncedIds.join(",");
    const patchRes = await fetch(`${baseDb}/rest/v1/watchlist_items?id=in.(${idList})`, {
      method: "PATCH",
      headers: dbHeaders,
      body: JSON.stringify({ last_synced_at: now.toISOString() }),
    });
    if (!patchRes.ok) {
      console.error(`[cron] Watchlist PATCH failed (${patchRes.status}): ${await patchRes.text()}`);
    }
  }

  return {
    attempted: items.length,
    written: snapshotsToInsert.length,
    pruned,
  };
}

export default {
  async scheduled(_event: ScheduledEvent, env: CronEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runWatchlistSync(env).then((summary) => {
        console.log("[cron] sync summary:", JSON.stringify(summary));
      }),
    );
  },
};
