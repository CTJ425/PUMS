import { compactKoKey } from "../../../shared/discordPush.ts";
import { decodeTooltipPayload, verifyTooltipSignature } from "../../../shared/tooltipCard.ts";
import { renderTooltipPng } from "../../../shared/tooltipRenderer.ts";
import { isSupabaseConfigured } from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

const UPSTREAM_ICON_HOST = "https://rebirth-maple.com/images/items";
const ICON_FETCH_TIMEOUT_MS = 1800;
const DICT_CACHE_TTL_MS = 6 * 3600 * 1000;
const SAFE_ICON_NAME_RE = /^[^/\\?#]+\.png$/i;

interface IconMaps {
  byCode: Map<string, string>;
  byCompactKo: Map<string, string>;
  fetchedAt: number;
}

let cachedIconMaps: IconMaps | null = null;

function extractFilename(imgPath: string): string | null {
  const clean = imgPath.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/images\/items\//, "");
  const base = clean.split("/").pop()?.trim() ?? "";
  return SAFE_ICON_NAME_RE.test(base) ? base : null;
}

function buildIconMapsFromRaw(rawText: string, nowMs: number): IconMaps | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? Array.isArray((parsed as { items?: unknown }).items)
        ? ((parsed as { items: unknown[] }).items)
        : Object.values(parsed as Record<string, unknown>)
      : [];

  const byCode = new Map<string, string>();
  const byCompactKo = new Map<string, string>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as { name?: unknown; img?: unknown; itemCode?: unknown; code?: unknown };
    if (typeof obj.img !== "string") continue;
    const file = extractFilename(obj.img);
    if (!file) continue;

    if (typeof obj.name === "string" && obj.name.trim()) {
      const koKey = compactKoKey(obj.name);
      if (!byCompactKo.has(koKey)) byCompactKo.set(koKey, file);
    }

    const explicitCode =
      typeof obj.itemCode === "string"
        ? obj.itemCode.trim()
        : typeof obj.code === "string"
          ? obj.code.trim()
          : "";
    if (explicitCode) {
      byCode.set(explicitCode, file);
    } else {
      const codeMatch = /_(\d+)\.png$/i.exec(file);
      if (codeMatch) byCode.set(codeMatch[1], file);
    }
  }
  return { byCode, byCompactKo, fetchedAt: nowMs };
}

async function getDictIconMaps(env: PagesEnv, origin: string): Promise<IconMaps | null> {
  const nowMs = Date.now();
  if (cachedIconMaps && nowMs - cachedIconMaps.fetchedAt < DICT_CACHE_TTL_MS) {
    return cachedIconMaps;
  }

  let rawText: string | null = null;
  if (env.MARKET_CACHE) {
    rawText = await env.MARKET_CACHE.get("dict:payload:items", "text").catch(() => null);
  }
  if (!rawText) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`${origin}/api/dict/items`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (res.ok) rawText = await res.text();
    } catch {
      // ignore
    } finally {
      clearTimeout(timer);
    }
  }
  if (!rawText) return cachedIconMaps;

  const built = buildIconMapsFromRaw(rawText, nowMs);
  if (built) cachedIconMaps = built;
  return built ?? cachedIconMaps;
}

async function fetchUpstreamIconPng(filename: string): Promise<Uint8Array | null> {
  if (!SAFE_ICON_NAME_RE.test(filename)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ICON_FETCH_TIMEOUT_MS);
  try {
    const iconRes = await fetch(`${UPSTREAM_ICON_HOST}/${encodeURIComponent(filename)}`, {
      headers: { Accept: "image/png", "User-Agent": "PUMS-Market-Companion/1.0" },
      signal: controller.signal,
    });
    if (iconRes.ok) {
      const buf = await iconRes.arrayBuffer();
      if (buf.byteLength > 0 && buf.byteLength <= 65_536) {
        return new Uint8Array(buf);
      }
    } else {
      await iconRes.body?.cancel().catch(() => {});
    }
  } catch {
    // Gracefully fall back
  } finally {
    clearTimeout(timer);
  }
  return null;
}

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

  let iconBytes: Uint8Array | null = payload.ic
    ? await fetchUpstreamIconPng(payload.ic)
    : null;

  if (!iconBytes && (payload.cd || payload.ko)) {
    const maps = await getDictIconMaps(env, url.origin);
    if (maps) {
      const dictFilename =
        (payload.cd ? maps.byCode.get(payload.cd) : undefined) ??
        (payload.ko ? maps.byCompactKo.get(compactKoKey(payload.ko)) : undefined);
      if (dictFilename && dictFilename !== payload.ic) {
        iconBytes = await fetchUpstreamIconPng(dictFilename);
      }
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
