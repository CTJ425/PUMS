import { decodeTooltipPayload, verifyTooltipSignature } from "../../../shared/tooltipCard.ts";
import { renderTooltipPng } from "../../../shared/tooltipRenderer.ts";
import { isSupabaseConfigured } from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

const UPSTREAM_ICON_HOST = "https://rebirth-maple.com/images/items";
const ICON_FETCH_TIMEOUT_MS = 1800;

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

  const cache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const payload = decodeTooltipPayload(d);
  if (!payload) {
    return new Response("Invalid payload", { status: 400 });
  }

  let iconBytes: Uint8Array | null = null;
  if (payload.ic && /^[^/\\?#]+\.png$/i.test(payload.ic)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ICON_FETCH_TIMEOUT_MS);
    try {
      const iconRes = await fetch(`${UPSTREAM_ICON_HOST}/${encodeURIComponent(payload.ic)}`, {
        headers: { Accept: "image/png", "User-Agent": "PUMS-Market-Companion/1.0" },
        signal: controller.signal,
      });
      if (iconRes.ok) {
        const buf = await iconRes.arrayBuffer();
        if (buf.byteLength > 0 && buf.byteLength <= 65_536) {
          iconBytes = new Uint8Array(buf);
        }
      } else {
        await iconRes.body?.cancel().catch(() => {});
      }
    } catch {
      // Gracefully render tooltip without icon if upstream times out
    } finally {
      clearTimeout(timer);
    }
  }

  const pngBytes = await renderTooltipPng(payload, iconBytes);
  const response = new Response(new Uint8Array(pngBytes), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });

  if (cache) {
    waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
};
