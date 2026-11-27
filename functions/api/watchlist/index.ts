import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import { normalizeExtra } from "../../../shared/extraKeys.ts";
import type { PriceSnapshotSummary, WatchlistItem } from "../../../shared/types.ts";
import { jsonResponse, type PagesEnv } from "../_lib/upstream.ts";
import {
  isSupabaseConfigured,
  supabaseFetch,
  verifyWatchlistWriteKey,
} from "../_lib/supabase.ts";

interface CreateWatchlistPayload {
  item_code: string;
  item_main_type: string;
  item_sub_type?: string | null;
  item_name_ko: string;
  item_name_zhtw?: string | null;
  extra_filter?: Record<string, unknown> | null;
  target_price?: number | null;
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ env }) => {
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ configured: false, items: [] }, 200);
  }

  const wlRes = await supabaseFetch<WatchlistItem[]>(
    env,
    "watchlist_items?select=*&is_active=eq.true&order=created_at.desc",
  );
  if (!wlRes.ok) {
    return jsonResponse({ error: wlRes.errorText ?? "Failed to read watchlist" }, 502);
  }

  const items = wlRes.data ?? [];
  if (items.length === 0) {
    return jsonResponse({ configured: true, items: [] }, 200);
  }

  const keysFilter = items.map((i) => `"${i.item_key.replace(/"/g, '\\"')}"`).join(",");
  const snapRes = await supabaseFetch<PriceSnapshotSummary[]>(
    env,
    `price_snapshots?select=id,item_key,bucket_ts,on_sale_count,has_more_listings,min_price,max_price,captured_at&item_key=in.(${encodeURIComponent(keysFilter)})&order=captured_at.desc&limit=${Math.min(200, items.length * 3)}`,
  );

  const latestByKey = new Map<string, PriceSnapshotSummary>();
  for (const snap of snapRes.data ?? []) {
    if (!latestByKey.has(snap.item_key)) {
      latestByKey.set(snap.item_key, snap);
    }
  }

  const enriched = items.map((item) => ({
    ...item,
    latest_snapshot: latestByKey.get(item.item_key) ?? null,
  }));
  return jsonResponse({ configured: true, items: enriched }, 200);
};

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
  const auth = await verifyWatchlistWriteKey(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.reason }, auth.status);
  }
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ error: "Supabase is not configured" }, 503);
  }

  let body: CreateWatchlistPayload;
  try {
    body = (await request.json()) as CreateWatchlistPayload;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  if (!body.item_code || !body.item_main_type || !body.item_name_ko) {
    return jsonResponse(
      { error: "item_code, item_main_type, and item_name_ko are required" },
      400,
    );
  }

  if (
    body.target_price != null &&
    (!Number.isFinite(body.target_price) || body.target_price < 0)
  ) {
    return jsonResponse({ error: "target_price must be a non-negative integer" }, 400);
  }

  const extraFilter = normalizeExtra(body.extra_filter ?? undefined);
  const itemKey = canonicalizeItemKey(
    body.item_main_type,
    body.item_sub_type ?? null,
    body.item_code,
    extraFilter,
  );

  const row = {
    item_key: itemKey,
    item_code: body.item_code.trim(),
    item_main_type: body.item_main_type.trim(),
    item_sub_type: body.item_sub_type?.trim() || null,
    item_name_ko: body.item_name_ko.trim(),
    item_name_zhtw: body.item_name_zhtw?.trim() || null,
    extra_filter: extraFilter,
    target_price: body.target_price != null ? Math.trunc(body.target_price) : null,
    is_active: true,
  };

  const upsertRes = await supabaseFetch<WatchlistItem[]>(
    env,
    "watchlist_items?on_conflict=item_key",
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([row]),
    },
  );
  if (!upsertRes.ok) {
    return jsonResponse({ error: upsertRes.errorText ?? "Failed to save watchlist item" }, 502);
  }
  return jsonResponse({ item: upsertRes.data?.[0] ?? row }, 201);
};
