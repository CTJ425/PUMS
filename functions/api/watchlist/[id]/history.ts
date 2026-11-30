import type { PriceSnapshotSummary, WatchlistItem } from "../../../../shared/types.ts";
import { resolveWatchlistOwner } from "../../_lib/discordAuth.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";
import { isSupabaseConfigured, supabaseFetch } from "../../_lib/supabase.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const onRequestGet: PagesFunction<PagesEnv> = async ({
  params,
  request,
  env,
}) => {
  const id = typeof params.id === "string" ? params.id : "";
  if (!UUID_RE.test(id)) {
    return jsonResponse({ error: "Invalid watchlist ID" }, 400);
  }
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ snapshots: [] }, 200);
  }

  const auth = await resolveWatchlistOwner(request, env, false);
  if (!auth.ok) {
    return jsonResponse({ error: auth.reason }, auth.status);
  }

  const url = new URL(request.url);
  const rawDays = Number(url.searchParams.get("days") ?? "7");
  const days = rawDays === 30 ? 30 : 7;

  const itemRes = await supabaseFetch<Pick<WatchlistItem, "item_key">[]>(
    env,
    `watchlist_items?select=item_key&id=eq.${encodeURIComponent(id)}&owner_discord_id=eq.${encodeURIComponent(auth.ownerId)}&limit=1`,
  );
  if (!itemRes.ok) {
    return jsonResponse({ error: "Failed to locate item" }, 502);
  }
  const itemKey = itemRes.data?.[0]?.item_key;
  if (!itemKey) {
    return jsonResponse({ error: "Watchlist item not found" }, 404);
  }

  const since = new Date(Date.now() - days * 86400 * 1000).toISOString();
  const snapRes = await supabaseFetch<PriceSnapshotSummary[]>(
    env,
    `price_snapshots?select=id,item_key,bucket_ts,on_sale_count,has_more_listings,min_price,max_price,captured_at&item_key=eq.${encodeURIComponent(itemKey)}&captured_at=gte.${encodeURIComponent(since)}&order=captured_at.desc&limit=5000`,
  );
  if (!snapRes.ok) {
    return jsonResponse({ error: "Failed to read snapshots" }, 502);
  }

  const snapshots = [...(snapRes.data ?? [])].reverse();
  return jsonResponse({ item_key: itemKey, days, snapshots }, 200);
};
