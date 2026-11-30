import type { WatchlistItem } from "../../../../shared/types.ts";
import { resolveWatchlistOwner, verifySameOrigin } from "../../_lib/discordAuth.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";
import { isSupabaseConfigured, supabaseFetch } from "../../_lib/supabase.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TARGET_PRICE = 9_000_000_000_000;

export const onRequestPatch: PagesFunction<PagesEnv> = async ({
  params,
  request,
  env,
}) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  const id = typeof params.id === "string" ? params.id : "";
  if (!UUID_RE.test(id)) {
    return jsonResponse({ error: "Invalid watchlist ID" }, 400);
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

  let body: { target_price?: number | null; is_active?: boolean };
  try {
    body = (await request.json()) as { target_price?: number | null; is_active?: boolean };
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const patch: Record<string, unknown> = {};
  if ("target_price" in body) {
    if (
      body.target_price !== null &&
      (typeof body.target_price !== "number" ||
        !Number.isSafeInteger(body.target_price) ||
        body.target_price < 0 ||
        body.target_price > MAX_TARGET_PRICE)
    ) {
      return jsonResponse({ error: "target_price must be null or a safe integer >= 0" }, 400);
    }
    patch.target_price = body.target_price;
    // Reset alert state when target price is updated so new threshold triggers promptly
    patch.last_alerted_price = null;
    patch.last_alerted_at = null;
  }
  if (typeof body.is_active === "boolean") {
    patch.is_active = body.is_active;
  }
  if (Object.keys(patch).length === 0) {
    return jsonResponse({ error: "No valid fields to update" }, 400);
  }

  const res = await supabaseFetch<WatchlistItem[]>(
    env,
    `watchlist_items?id=eq.${encodeURIComponent(id)}&owner_discord_id=eq.${encodeURIComponent(auth.ownerId)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(patch),
    },
  );
  if (!res.ok) {
    return jsonResponse({ error: "Update failed" }, 502);
  }
  if (!res.data || res.data.length === 0) {
    return jsonResponse({ error: "Watchlist item not found" }, 404);
  }
  return jsonResponse({ item: res.data[0] }, 200);
};

export const onRequestDelete: PagesFunction<PagesEnv> = async ({
  params,
  request,
  env,
}) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  const id = typeof params.id === "string" ? params.id : "";
  if (!UUID_RE.test(id)) {
    return jsonResponse({ error: "Invalid watchlist ID" }, 400);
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

  const res = await supabaseFetch<unknown>(
    env,
    `watchlist_items?id=eq.${encodeURIComponent(id)}&owner_discord_id=eq.${encodeURIComponent(auth.ownerId)}`,
    { method: "DELETE" },
  );
  if (!res.ok) {
    return jsonResponse({ error: "Delete failed" }, 502);
  }
  return jsonResponse({ deleted: true, id }, 200);
};
