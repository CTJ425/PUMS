import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import { normalizeExtra } from "../../../shared/extraKeys.ts";
import type { PriceSnapshotSummary, WatchlistItem } from "../../../shared/types.ts";
import { jsonResponse, type PagesEnv } from "../_lib/upstream.ts";
import { resolveWatchlistOwner, verifySameOrigin } from "../_lib/discordAuth.ts";
import { isSupabaseConfigured, supabaseFetch } from "../_lib/supabase.ts";

const MAX_WATCHLIST_ITEMS = 20;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TARGET_PRICE = 9_000_000_000_000;

interface CreateWatchlistPayload {
  item_code?: unknown;
  item_main_type?: unknown;
  item_sub_type?: unknown;
  item_name_ko?: unknown;
  item_name_zhtw?: unknown;
  extra_filter?: unknown;
  target_price?: unknown;
}

function escapePostgrestInToken(val: string): string {
  return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ configured: false, items: [] }, 200);
  }

  const auth = await resolveWatchlistOwner(request, env, false);
  if (!auth.ok) {
    return jsonResponse(
      { configured: true, requiresAuth: Boolean(auth.requiresDiscordAuth), items: [] },
      200,
    );
  }

  const wlRes = await supabaseFetch<WatchlistItem[]>(
    env,
    `watchlist_items?select=*&owner_discord_id=eq.${encodeURIComponent(auth.ownerId)}&is_active=eq.true&order=created_at.desc`,
  );
  if (!wlRes.ok) {
    return jsonResponse({ error: wlRes.errorText ?? "Failed to read watchlist" }, 502);
  }

  const items = wlRes.data ?? [];
  if (items.length === 0) {
    return jsonResponse({ configured: true, items: [] }, 200);
  }

  const keysFilter = items.map((i) => escapePostgrestInToken(i.item_key)).join(",");
  const snapRes = await supabaseFetch<PriceSnapshotSummary[]>(
    env,
    `price_snapshots?select=id,item_key,bucket_ts,on_sale_count,has_more_listings,min_price,max_price,captured_at&item_key=in.(${encodeURIComponent(keysFilter)})&order=captured_at.desc&limit=${Math.min(1000, Math.max(50, items.length * 10))}`,
  );
  if (!snapRes.ok) {
    return jsonResponse({ error: "Failed to read price snapshots" }, 502);
  }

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
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  const auth = await resolveWatchlistOwner(request, env, true);
  if (!auth.ok) {
    return jsonResponse(
      { error: auth.reason, requiresAuth: Boolean(auth.requiresDiscordAuth) },
      auth.status,
    );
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

  const itemCode = typeof body?.item_code === "string" ? body.item_code.trim() : "";
  const itemMainType = typeof body?.item_main_type === "string" ? body.item_main_type.trim() : "";
  const itemSubType =
    typeof body?.item_sub_type === "string" && body.item_sub_type.trim()
      ? body.item_sub_type.trim()
      : null;
  const itemNameKo = typeof body?.item_name_ko === "string" ? body.item_name_ko.trim() : "";
  const itemNameZhTw =
    typeof body?.item_name_zhtw === "string" && body.item_name_zhtw.trim()
      ? body.item_name_zhtw.trim()
      : null;

  if (!SAFE_ID_RE.test(itemCode) || !SAFE_ID_RE.test(itemMainType) || !itemNameKo) {
    return jsonResponse(
      { error: "Valid item_code, item_main_type, and item_name_ko are required" },
      400,
    );
  }
  if (itemSubType !== null && !SAFE_ID_RE.test(itemSubType)) {
    return jsonResponse({ error: "Invalid item_sub_type" }, 400);
  }
  if (itemNameKo.length > 160 || (itemNameZhTw && itemNameZhTw.length > 160)) {
    return jsonResponse({ error: "Item name exceeds maximum length" }, 400);
  }

  if (
    body.target_price != null &&
    (typeof body.target_price !== "number" ||
      !Number.isSafeInteger(body.target_price) ||
      body.target_price < 0 ||
      body.target_price > MAX_TARGET_PRICE)
  ) {
    return jsonResponse(
      { error: "target_price must be a non-negative integer within safe range" },
      400,
    );
  }

  if (
    body.extra_filter != null &&
    (typeof body.extra_filter !== "object" || Array.isArray(body.extra_filter))
  ) {
    return jsonResponse({ error: "extra_filter must be a key-value object" }, 400);
  }

  const rawExtraObj = (body.extra_filter ?? undefined) as Record<string, unknown> | undefined;
  if (rawExtraObj && Object.keys(rawExtraObj).length > 32) {
    return jsonResponse({ error: "extra_filter exceeds key limit" }, 400);
  }

  const extraFilter = normalizeExtra(rawExtraObj);
  if (JSON.stringify(extraFilter).length > 4096) {
    return jsonResponse({ error: "extra_filter exceeds maximum serialized size" }, 400);
  }

  const itemKey = canonicalizeItemKey(itemMainType, itemSubType, itemCode, extraFilter);

  const existingRes = await supabaseFetch<Array<Pick<WatchlistItem, "item_key">>>(
    env,
    `watchlist_items?select=item_key&owner_discord_id=eq.${encodeURIComponent(auth.ownerId)}&is_active=eq.true`,
  );
  if (!existingRes.ok) {
    return jsonResponse({ error: "Failed to check watchlist capacity" }, 502);
  }
  const activeItems = existingRes.data ?? [];
  const alreadyPresent = activeItems.some((entry) => entry.item_key === itemKey);
  if (!alreadyPresent && activeItems.length >= MAX_WATCHLIST_ITEMS) {
    return jsonResponse(
      { error: `Watchlist limit reached (${MAX_WATCHLIST_ITEMS} items max)` },
      409,
    );
  }

  const row = {
    owner_discord_id: auth.ownerId,
    item_key: itemKey,
    item_code: itemCode,
    item_main_type: itemMainType,
    item_sub_type: itemSubType,
    item_name_ko: itemNameKo,
    item_name_zhtw: itemNameZhTw,
    extra_filter: extraFilter,
    target_price: body.target_price != null ? body.target_price : null,
    is_active: true,
  };

  const upsertRes = await supabaseFetch<WatchlistItem[]>(
    env,
    "watchlist_items?on_conflict=owner_discord_id,item_key",
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([row]),
    },
  );
  if (!upsertRes.ok) {
    return jsonResponse({ error: "Failed to save watchlist item" }, 502);
  }
  return jsonResponse({ item: upsertRes.data?.[0] ?? row }, 201);
};
