import { CATEGORY_LABELS_ZHTW } from "../../../shared/categories.ts";
import {
  DISCORD_INTERACTION_TYPE,
  DISCORD_MESSAGE_FLAG_EPHEMERAL,
  DISCORD_RESPONSE_TYPE,
  applySpotlightInteraction,
  buildBotPriceMessage,
  buildBotSpotlightMessage,
  decodeSpotlightCustomId,
  verifyDiscordSignature,
  type BotPriceResultItem,
  type SpotlightViewState,
} from "../../../shared/discordBot.ts";
import { parseDiscordNaturalQuery } from "../../../shared/discordNlParser.ts";
import {
  buildTop5BoardPayload,
  compactKoKey,
  getTaiwanTimeParts,
} from "../../../shared/discordPush.ts";
import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import {
  buildSpotlightScopeKey,
  clampSpotlightThreshold,
  defaultSpotlightThreshold,
  filterSpotlightSuperset,
  isSpotlightJobId,
  isSpotlightSlot,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightVariant,
} from "../../../shared/spotlight.ts";
import { buildSignedBoardUrl } from "../../../shared/tooltipCard.ts";
import type { GroupedItem, PagedResponse } from "../../../shared/types.ts";
import { emitLog } from "../_lib/logger.ts";
import { getBenchmarkCacheBatch, getSpotlightSnapshotsBatch } from "../_lib/supabaseCache.ts";
import { UPSTREAM_BASE, fetchUpstreamJson, type PagesEnv } from "../_lib/upstream.ts";

const SUMMARY_STALE_WARNING_MS = 60 * 60_000;
const LOCALE_CACHE_TTL_MS = 6 * 60 * 60_000;

interface NameLocaleEntry {
  ko?: string;
  zh?: string;
  zhTw?: string;
  zhCn?: string;
  en?: string;
}

interface CachedLocaleDict {
  loadedAt: number;
  koToZhTw: Map<string, string>;
  entries: Array<{ ko: string; zhTw: string; searchHaystack: string }>;
}

let cachedLocale: CachedLocaleDict | null = null;

function jsonInteractionResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function parseLocaleRaw(raw: string): CachedLocaleDict | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const koToZhTw = new Map<string, string>();
    const entries: Array<{ ko: string; zhTw: string; searchHaystack: string }> = [];

    const pushEntry = (koRaw: string, zhTwRaw: string, extras: string[] = []) => {
      const ko = koRaw.trim();
      const zhTw = zhTwRaw.trim() || ko;
      if (!ko) return;
      koToZhTw.set(compactKoKey(ko), zhTw);
      const haystack = [ko, zhTw, ...extras].filter(Boolean).join(" ").toLowerCase();
      entries.push({ ko, zhTw, searchHaystack: haystack });
    };

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const e = item as NameLocaleEntry;
        if (typeof e.ko === "string") {
          const zh = e.zhTw || e.zh || e.zhCn || e.ko;
          pushEntry(e.ko, zh, [e.zhCn ?? "", e.en ?? ""]);
        }
      }
    } else if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") {
          pushEntry(k, v);
        } else if (v && typeof v === "object") {
          const e = v as NameLocaleEntry;
          const zh = e.zhTw || e.zh || e.zhCn || k;
          pushEntry(e.ko || k, zh, [e.zhCn ?? "", e.en ?? ""]);
        }
      }
    }

    return { loadedAt: Date.now(), koToZhTw, entries };
  } catch {
    return null;
  }
}

async function loadLocaleDict(env: PagesEnv): Promise<CachedLocaleDict> {
  if (cachedLocale && Date.now() - cachedLocale.loadedAt < LOCALE_CACHE_TTL_MS) {
    return cachedLocale;
  }

  let raw: string | null = null;
  if (env.MARKET_CACHE) {
    raw = await env.MARKET_CACHE.get("dict:payload:name-locale", "text").catch(() => null);
  }
  if (!raw) {
    try {
      const res = await fetch(`${UPSTREAM_BASE}/assets/name-locale.json`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) raw = await res.text();
    } catch {
      // ignore
    }
  }

  const parsed = raw ? parseLocaleRaw(raw) : null;
  if (parsed) {
    cachedLocale = parsed;
    return parsed;
  }
  return { loadedAt: Date.now(), koToZhTw: new Map(), entries: [] };
}

async function resolveSpotlightMessage(params: {
  env: PagesEnv;
  origin: string;
  state: SpotlightViewState;
  querySummary?: string;
}): Promise<Record<string, unknown>> {
  const { env, origin, state, querySummary } = params;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const publicAppUrl = env.PUBLIC_APP_URL?.trim() || origin;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";

  const exactScopeKey = buildSpotlightScopeKey(state.jobId, state.slot, state.op, state.threshold);
  const defaultThr = defaultSpotlightThreshold(state.jobId, state.slot);
  const defaultScopeKey = buildSpotlightScopeKey(state.jobId, state.slot, "gte", defaultThr);
  const scopeKeys = exactScopeKey === defaultScopeKey ? [exactScopeKey] : [exactScopeKey, defaultScopeKey];

  const [snapMap, locale] = await Promise.all([
    getSpotlightSnapshotsBatch(env, scopeKeys),
    loadLocaleDict(env),
  ]);

  let variants: SpotlightVariant[] = [];
  let fetchedAtMs = NaN;

  const exactSnap = snapMap.get(exactScopeKey);
  if (exactSnap) {
    variants = exactSnap.payload.variants;
    fetchedAtMs = exactSnap.fetchedAtMs;
  } else {
    const supersetSnap = snapMap.get(defaultScopeKey);
    if (supersetSnap) {
      const filtered = filterSpotlightSuperset(
        supersetSnap.payload,
        state.op,
        state.threshold,
      );
      if (filtered) {
        variants = filtered.variants;
        fetchedAtMs = supersetSnap.fetchedAtMs;
      }
    }
  }

  const filteredTop10 = variants
    .filter((v) => state.maxPrice == null || v.minPrice <= state.maxPrice)
    .toSorted((a, b) => a.minPrice - b.minPrice || b.onSaleCount - a.onSaleCount)
    .slice(0, 10);

  const effectivePage: 1 | 2 = state.page === 2 && filteredTop10.length > 5 ? 2 : 1;
  const effectiveState: SpotlightViewState = { ...state, page: effectivePage };
  const startIdx = effectivePage === 2 ? 5 : 0;
  const pageVariants = filteredTop10.slice(startIdx, startIdx + 5);

  const staleWarning = !Number.isFinite(fetchedAtMs) || nowMs - fetchedAtMs > SUMMARY_STALE_WARNING_MS;
  const snapshotTimeLabel = Number.isFinite(fetchedAtMs)
    ? getTaiwanTimeParts(fetchedAtMs).timeLabel
    : "尚未同步";
  const resolveZhTwName = (ko: string) => locale.koToZhTw.get(compactKoKey(ko)) ?? ko;

  let boardUrl: string | undefined;
  if (pageVariants.length > 0 && serviceKey && publicAppUrl) {
    const benchMap = await getBenchmarkCacheBatch(
      env,
      pageVariants.map((v) => v.variantId),
    );
    const avgMap = new Map<string, number | null>();
    for (const [k, v] of benchMap) {
      avgMap.set(k, v.entry.avgPrice30d);
    }

    const boardPayload = buildTop5BoardPayload({
      jobId: effectiveState.jobId,
      slot: effectiveState.slot,
      op: effectiveState.op,
      threshold: effectiveState.threshold,
      variants: pageVariants,
      resolveZhTwName,
      avgPriceByVariantId: avgMap,
      snapshotTimeLabel,
      rankOffset: startIdx,
    });
    boardUrl = (await buildSignedBoardUrl(publicAppUrl, boardPayload, serviceKey)) ?? undefined;
  }

  return buildBotSpotlightMessage({
    state: effectiveState,
    variants: filteredTop10,
    resolveZhTwName,
    boardUrl,
    snapshotTimeLabel,
    staleWarning,
    publicAppUrl,
    nowIso,
    querySummary,
  });
}

async function resolvePriceMessage(params: {
  env: PagesEnv;
  origin: string;
  query: string;
  maxPrice?: number | null;
}): Promise<Record<string, unknown>> {
  const { env, origin, query, maxPrice } = params;
  const nowIso = new Date().toISOString();
  const publicAppUrl = env.PUBLIC_APP_URL?.trim() || origin;
  const locale = await loadLocaleDict(env);

  const qLower = query.trim().toLowerCase();
  const matchedKoNames: string[] = [];
  const seenKo = new Set<string>();

  // 1. Exact or prefix/substring matches from bilingual dictionary
  for (const entry of locale.entries) {
    if (entry.searchHaystack.includes(qLower) && !seenKo.has(entry.ko)) {
      seenKo.add(entry.ko);
      matchedKoNames.push(entry.ko);
      if (matchedKoNames.length >= 4) break;
    }
  }
  if (matchedKoNames.length === 0) {
    matchedKoNames.push(query.trim());
  }

  // 2. Query upstream market grouped listings (up to 3 candidate item names to keep latency low)
  const collected: GroupedItem[] = [];
  for (const koName of matchedKoNames.slice(0, 3)) {
    const qs = new URLSearchParams({
      search: koName,
      sort: "PRICE_ASC",
      page: "0",
      size: "10",
    });
    const res = await fetchUpstreamJson(
      `${UPSTREAM_BASE}/api/marketplace/items/grouped?${qs.toString()}`,
      { env, signal: AbortSignal.timeout(6000) },
    );
    const parsedPage = res.parsed?.data as PagedResponse<GroupedItem> | undefined;
    if (res.ok && Array.isArray(parsedPage?.items)) {
      collected.push(...parsedPage.items);
    }
  }

  // Dedupe by canonical key and sort by minPrice ascending
  const byKey = new Map<string, GroupedItem>();
  for (const item of collected) {
    const key = canonicalizeItemKey(item.itemMainType, item.itemSubType, item.itemCode, {});
    const prev = byKey.get(key);
    if (!prev || item.minPrice < prev.minPrice) {
      byKey.set(key, item);
    }
  }

  const sorted = [...byKey.values()]
    .toSorted((a, b) => a.minPrice - b.minPrice)
    .slice(0, 10);

  // 3. Batch-read 30d benchmark cache from Supabase L2
  const keys = sorted.map((it) =>
    canonicalizeItemKey(it.itemMainType, it.itemSubType, it.itemCode, {}),
  );
  const benchMap = await getBenchmarkCacheBatch(env, keys);

  const items: BotPriceResultItem[] = sorted.map((it, idx) => {
    const zh = locale.koToZhTw.get(compactKoKey(it.itemName)) ?? it.itemName;
    const subTypeLabel = it.itemSubType ? CATEGORY_LABELS_ZHTW[it.itemSubType] : undefined;
    return {
      nameZh: zh,
      nameKo: it.itemName,
      minPrice: it.minPrice,
      onSaleCount: it.onSaleCount,
      avgPrice30d: benchMap.get(keys[idx])?.entry.avgPrice30d ?? null,
      subTypeLabel,
    };
  });

  return buildBotPriceMessage({
    query,
    items,
    maxPrice,
    publicAppUrl,
    nowIso,
  });
}

async function editDeferredDiscordReply(
  applicationId: string,
  interactionToken: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(interactionToken)}/messages/@original`;
  await fetch(url, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "PUMS-Market-Bot/1.1",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  }).catch((err) => {
    console.error("[discord/interactions] editDeferredReply failed:", err);
  });
}

interface DiscordOption {
  name: string;
  value?: string | number | boolean;
}

interface DiscordInteractionPayload {
  type: number;
  application_id?: string;
  token?: string;
  data?: {
    name?: string;
    options?: DiscordOption[];
    custom_id?: string;
    values?: string[];
  };
}

function getOption<T extends string | number>(
  options: readonly DiscordOption[] | undefined,
  name: string,
): T | undefined {
  const found = options?.find((o) => o.name === name);
  return found?.value as T | undefined;
}

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env, waitUntil }) => {
  const startedAt = Date.now();
  const publicKey = env.DISCORD_PUBLIC_KEY?.trim() || "";
  if (!publicKey) {
    return jsonInteractionResponse({ error: "Discord bot not configured" }, 503);
  }

  const signature = request.headers.get("X-Signature-Ed25519") ?? "";
  const timestamp = request.headers.get("X-Signature-Timestamp") ?? "";
  const rawBody = await request.text();

  const isValid = await verifyDiscordSignature({
    publicKeyHex: publicKey,
    signatureHex: signature,
    timestamp,
    rawBody,
  });
  if (!isValid) {
    return new Response("Invalid request signature", { status: 401 });
  }

  let interaction: DiscordInteractionPayload;
  try {
    interaction = JSON.parse(rawBody) as DiscordInteractionPayload;
  } catch {
    return jsonInteractionResponse({ error: "Invalid JSON" }, 400);
  }

  // 1. Discord Endpoint Verification PING
  if (interaction.type === DISCORD_INTERACTION_TYPE.PING) {
    return jsonInteractionResponse({ type: DISCORD_RESPONSE_TYPE.PONG });
  }

  const origin = new URL(request.url).origin;

  // 2. Slash Commands (/spotlight, /price, /ask)
  if (interaction.type === DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND) {
    const cmdName = interaction.data?.name ?? "";
    const options = interaction.data?.options;

    if (cmdName === "spotlight") {
      const rawJob = getOption<string>(options, "job");
      const rawSlot = getOption<string>(options, "slot");
      const rawThr = getOption<number>(options, "threshold");
      const rawMax = getOption<number>(options, "max_price");

      const jobId: SpotlightJobId = rawJob && isSpotlightJobId(rawJob) ? rawJob : "warrior";
      const slot: SpotlightSlot = rawSlot && isSpotlightSlot(rawSlot) ? rawSlot : "weapon";
      const threshold =
        typeof rawThr === "number"
          ? clampSpotlightThreshold(rawThr, jobId, slot)
          : defaultSpotlightThreshold(jobId, slot);
      const maxPrice = typeof rawMax === "number" && rawMax > 0 ? Math.trunc(rawMax) : null;

      const msg = await resolveSpotlightMessage({
        env,
        origin,
        state: { jobId, slot, op: "gte", threshold, maxPrice, page: 1 },
      });

      emitLog(
        "info",
        {
          event: "discord_bot_cmd",
          route: "discord/interactions",
          status: 200,
          ms: Date.now() - startedAt,
          cmd: "spotlight",
          jobId,
          slot,
        },
        env,
        { waitUntil },
      );

      return jsonInteractionResponse({
        type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
        data: msg,
      });
    }

    if (cmdName === "price") {
      const query = (getOption<string>(options, "query") ?? "").trim();
      if (!query) {
        return jsonInteractionResponse({
          type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            content: "請輸入要查詢的道具名稱關鍵字。",
            flags: DISCORD_MESSAGE_FLAG_EPHEMERAL,
          },
        });
      }

      const appId = interaction.application_id ?? "";
      const token = interaction.token ?? "";
      if (appId && token) {
        waitUntil(
          resolvePriceMessage({ env, origin, query }).then((msg) =>
            editDeferredDiscordReply(appId, token, msg),
          ),
        );
        return jsonInteractionResponse({
          type: DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
        });
      }

      const msg = await resolvePriceMessage({ env, origin, query });
      return jsonInteractionResponse({
        type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
        data: msg,
      });
    }

    if (cmdName === "ask") {
      const rawQuery = (getOption<string>(options, "query") ?? "").trim();
      const parsed = parseDiscordNaturalQuery(rawQuery);

      if (parsed.kind === "help") {
        return jsonInteractionResponse({
          type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            content: parsed.reason,
            flags: DISCORD_MESSAGE_FLAG_EPHEMERAL,
          },
        });
      }

      if (parsed.kind === "spotlight") {
        const msg = await resolveSpotlightMessage({
          env,
          origin,
          state: {
            jobId: parsed.jobId,
            slot: parsed.slot,
            op: parsed.op,
            threshold: parsed.threshold,
            maxPrice: parsed.maxPrice,
            page: parsed.page,
          },
          querySummary: parsed.summary,
        });
        return jsonInteractionResponse({
          type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
          data: msg,
        });
      }

      const appId = interaction.application_id ?? "";
      const token = interaction.token ?? "";
      if (appId && token) {
        waitUntil(
          resolvePriceMessage({
            env,
            origin,
            query: parsed.query,
            maxPrice: parsed.maxPrice,
          }).then((msg) => editDeferredDiscordReply(appId, token, msg)),
        );
        return jsonInteractionResponse({
          type: DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
        });
      }

      const msg = await resolvePriceMessage({
        env,
        origin,
        query: parsed.query,
        maxPrice: parsed.maxPrice,
      });
      return jsonInteractionResponse({
        type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
        data: msg,
      });
    }

    return jsonInteractionResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: {
        content: `未知指令：\`/${cmdName}\`，請使用 \`/spotlight\`、\`/price\` 或 \`/ask\`。`,
        flags: DISCORD_MESSAGE_FLAG_EPHEMERAL,
      },
    });
  }

  // 3. Interactive Message Components (Select Menu & Pagination/Slot Buttons)
  if (interaction.type === DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT) {
    const customId = interaction.data?.custom_id ?? "";
    const decoded = decodeSpotlightCustomId(customId);
    if (!decoded) {
      return jsonInteractionResponse({
        type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: "此互動按鈕已過期或格式無效，請重新輸入 `/spotlight`。",
          flags: DISCORD_MESSAGE_FLAG_EPHEMERAL,
        },
      });
    }

    const nextState = applySpotlightInteraction(decoded, interaction.data?.values);
    const msg = await resolveSpotlightMessage({
      env,
      origin,
      state: nextState,
    });

    return jsonInteractionResponse({
      type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
      data: msg,
    });
  }

  return jsonInteractionResponse({ error: "Unsupported interaction type" }, 400);
};
