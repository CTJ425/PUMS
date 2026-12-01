import { decodeTooltipPayload, verifyTooltipSignature } from "../../../shared/tooltipCard.ts";
import { renderTooltipPng } from "../../../shared/tooltipRenderer.ts";
import { resolveAndFetchItemIcon } from "../_lib/itemIcons.ts";
import { isSupabaseConfigured } from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env, waitUntil }) => {
  if (!isSupabaseConfigured(env)) {
    return new Response("Service unavailable", { status: 503 });
  }

  const url = new URL(request.url);
  const d = url.searchParams.get("d") ?? "";
  const s = url.searchParams.get("s") ?? "";

  const secret = env.SUPABASE_SERVICE_ROLE_KEY!.trim();
  const validSig = await verifyTooltipSignature(d, s, secret);
  if (!validSig) {
    return new Response("Forbidden", { status: 403 });
  }

  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const payload = decodeTooltipPayload(d);
  if (!payload) {
    return new Response("Invalid payload", { status: 400 });
  }

  const wantsIcon = Boolean(payload.ic || payload.cd || payload.ko);
  const iconBytes = wantsIcon
    ? await resolveAndFetchItemIcon(
        { ic: payload.ic, cd: payload.cd, ko: payload.ko },
        env,
        url.origin,
        waitUntil,
      )
    : null;

  const missingRequestedIcon = wantsIcon && !iconBytes;
  const pngBytes = await renderTooltipPng(payload, iconBytes);
  const response = new Response(new Uint8Array(pngBytes), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": missingRequestedIcon
        ? "public, max-age=60"
        : "public, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });

  if (cache && !missingRequestedIcon) {
    waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
};
