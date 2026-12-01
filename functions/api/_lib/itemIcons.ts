import { compactKoKey } from "../../../shared/discordPush.ts";
import type { PagesEnv } from "./upstream.ts";

const UPSTREAM_ICON_HOST = "https://rebirth-maple.com/images/items";
const ICON_FETCH_TIMEOUT_MS = 1800;
const DICT_CACHE_TTL_MS = 6 * 3600 * 1000;
export const ICON_MAP_KV_KEY = "dict:icon-map:v1";
const SAFE_ICON_NAME_RE = /^[^/\\?#]+\.png$/i;

export interface CompactIconMapPayload {
  byCode: Record<string, string>;
  byKo: Record<string, string>;
}

interface IconMapsCache {
  byCode: Map<string, string>;
  byKo: Map<string, string>;
  fetchedAt: number;
}

let cachedIconMaps: IconMapsCache | null = null;

function extractFilename(imgPath: string): string | null {
  const clean = imgPath.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/images\/items\//, "");
  const base = clean.split("/").pop()?.trim() ?? "";
  return SAFE_ICON_NAME_RE.test(base) ? base : null;
}

/**
 * Extracts a compact { byCode, byKo } icon filename lookup table from raw gameinfo-items JSON.
 * Supports itemId (number/string), marketItemId, itemCode/code, _<digits>.png suffix, and compact Korean name.
 */
export function buildIconMapPayloadFromRaw(rawText: string): CompactIconMapPayload | null {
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
        ? (parsed as { items: unknown[] }).items
        : Object.values(parsed as Record<string, unknown>)
      : [];

  const byCode: Record<string, string> = {};
  const byKo: Record<string, string> = {};

  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as {
      name?: unknown;
      img?: unknown;
      itemId?: unknown;
      marketItemId?: unknown;
      itemCode?: unknown;
      code?: unknown;
    };
    if (typeof obj.img !== "string") continue;
    const file = extractFilename(obj.img);
    if (!file) continue;

    if (typeof obj.name === "string" && obj.name.trim()) {
      const koKey = compactKoKey(obj.name);
      if (!(koKey in byKo)) byKo[koKey] = file;
    }

    const codeCandidates: string[] = [];
    for (const rawId of [obj.itemId, obj.marketItemId, obj.itemCode, obj.code]) {
      if (typeof rawId === "number" && Number.isFinite(rawId)) {
        codeCandidates.push(String(rawId));
      } else if (typeof rawId === "string" && rawId.trim()) {
        codeCandidates.push(rawId.trim());
      }
    }
    const suffixMatch = /_(\d+)\.png$/i.exec(file);
    if (suffixMatch) codeCandidates.push(suffixMatch[1]);

    for (const c of codeCandidates) {
      if (!(c in byCode)) byCode[c] = file;
    }
  }
  return { byCode, byKo };
}

function hydrateMaps(payload: CompactIconMapPayload, nowMs: number): IconMapsCache {
  return {
    byCode: new Map(Object.entries(payload.byCode)),
    byKo: new Map(Object.entries(payload.byKo)),
    fetchedAt: nowMs,
  };
}

let inFlightIconMaps: Promise<IconMapsCache | null> | null = null;

async function getDictIconMaps(
  env: PagesEnv,
  origin: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<IconMapsCache | null> {
  const nowMs = Date.now();
  if (cachedIconMaps && nowMs - cachedIconMaps.fetchedAt < DICT_CACHE_TTL_MS) {
    return cachedIconMaps;
  }
  if (inFlightIconMaps) {
    return inFlightIconMaps;
  }

  inFlightIconMaps = (async () => {
    try {
      // Fast path: lightweight pre-built icon map in KV (~120KB, <0.5ms parse)
      if (env.MARKET_CACHE) {
        const compactRaw = await env.MARKET_CACHE.get(ICON_MAP_KV_KEY, "text").catch(() => null);
        if (compactRaw) {
          try {
            const parsed = JSON.parse(compactRaw) as CompactIconMapPayload;
            if (parsed && typeof parsed.byCode === "object" && typeof parsed.byKo === "object") {
              cachedIconMaps = hydrateMaps(parsed, nowMs);
              return cachedIconMaps;
            }
          } catch {
            // Fall through to full dict
          }
        }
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

      const built = buildIconMapPayloadFromRaw(rawText);
      if (built) {
        if (env.MARKET_CACHE) {
          const putPromise = env.MARKET_CACHE.put(ICON_MAP_KV_KEY, JSON.stringify(built), {
            expirationTtl: 86_400,
          }).catch(() => {});
          if (waitUntil) waitUntil(putPromise);
        }
        cachedIconMaps = hydrateMaps(built, nowMs);
        return cachedIconMaps;
      }
      return cachedIconMaps;
    } finally {
      inFlightIconMaps = null;
    }
  })();

  return inFlightIconMaps;
}

export async function fetchCachedItemIconPng(
  filename: string,
  env: PagesEnv,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Uint8Array | null> {
  if (!SAFE_ICON_NAME_RE.test(filename)) return null;

  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const edgeCacheKey = new Request(
    `https://cache.pums.internal/item-icon/${encodeURIComponent(filename)}`,
    { method: "GET" },
  );
  if (cache) {
    const hit = await cache.match(edgeCacheKey).catch(() => undefined);
    if (hit && hit.ok) {
      const buf = await hit.arrayBuffer();
      if (buf.byteLength > 0) return new Uint8Array(buf);
    }
  }

  const relayBase = env.UPSTREAM_RELAY_URL?.trim().replace(/\/+$/, "");
  const relaySecret = env.UPSTREAM_RELAY_SECRET?.trim();
  const tryUrls: Array<{ url: string; headers: Record<string, string> }> = [];
  if (relayBase) {
    tryUrls.push({
      url: `${relayBase}/images/items/${encodeURIComponent(filename)}`,
      headers: {
        Accept: "image/png",
        "User-Agent": "PUMS-Market-Companion/1.0",
        ...(relaySecret ? { "X-Relay-Secret": relaySecret } : {}),
      },
    });
  }
  tryUrls.push({
    url: `${UPSTREAM_ICON_HOST}/${encodeURIComponent(filename)}`,
    headers: { Accept: "image/png", "User-Agent": "PUMS-Market-Companion/1.0" },
  });

  for (const target of tryUrls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ICON_FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(target.url, { headers: target.headers, signal: controller.signal });
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 0 && buf.byteLength <= 65_536) {
          const bytes = new Uint8Array(buf);
          if (cache && waitUntil) {
            waitUntil(
              cache
                .put(
                  edgeCacheKey,
                  new Response(bytes, {
                    status: 200,
                    headers: {
                      "Content-Type": "image/png",
                      "Cache-Control": "public, max-age=604800, immutable",
                    },
                  }),
                )
                .catch(() => {}),
            );
          }
          return bytes;
        }
      } else {
        await res.body?.cancel().catch(() => {});
        if (res.status === 404) return null; // Definite miss, no need to fallback to direct
      }
    } catch {
      // Try next source
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export async function resolveAndFetchItemIcon(
  hint: { ic?: string; cd?: string; ko?: string },
  env: PagesEnv,
  origin: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Uint8Array | null> {
  if (hint.ic) {
    const direct = await fetchCachedItemIconPng(hint.ic, env, waitUntil);
    if (direct) return direct;
  }
  if (hint.cd || hint.ko) {
    const maps = await getDictIconMaps(env, origin, waitUntil);
    if (maps) {
      const dictFilename =
        (hint.cd ? maps.byCode.get(hint.cd) : undefined) ??
        (hint.ko ? maps.byKo.get(compactKoKey(hint.ko)) : undefined);
      if (dictFilename && dictFilename !== hint.ic) {
        return fetchCachedItemIconPng(dictFilename, env, waitUntil);
      }
    }
  }
  return null;
}
