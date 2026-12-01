import { decodeTop5BoardPayload, verifyBoardSignature } from "../../../shared/tooltipCard.ts";
import { renderTop5BoardPng } from "../../../shared/tooltipRenderer.ts";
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
  const validSig = await verifyBoardSignature(d, s, secret);
  if (!validSig) {
    return new Response("Forbidden", { status: 403 });
  }

  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const board = await decodeTop5BoardPayload(d);
  if (!board) {
    return new Response("Invalid payload", { status: 400 });
  }

  const iconBytesList = await Promise.all(
    board.it.map((item) =>
      item.ic || item.cd || item.ko
        ? resolveAndFetchItemIcon(
            { ic: item.ic, cd: item.cd, ko: item.ko },
            env,
            url.origin,
            waitUntil,
          )
        : Promise.resolve(null),
    ),
  );

  const anyMissingRequestedIcon = board.it.some(
    (item, i) => Boolean(item.ic || item.cd || item.ko) && !iconBytesList[i],
  );

  const pngBytes = await renderTop5BoardPng(board, iconBytesList);
  const response = new Response(new Uint8Array(pngBytes), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": anyMissingRequestedIcon
        ? "public, max-age=60"
        : "public, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });

  if (cache && !anyMissingRequestedIcon) {
    waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
};
