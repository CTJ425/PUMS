import { parseDiscordWebhookUrl } from "./discord.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  SPOTLIGHT_STAT_OP_SYMBOLS,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightStatOp,
  type SpotlightVariant,
} from "./spotlight.ts";

const DISCORD_SNOWFLAKE_RE = /^\d{17,20}$/;

export const UPSTREAM_IMAGE_HOST = "https://rebirth-maple.com";

export interface DiscordPushConfigDto {
  enabled: boolean;
  hasDefaultWebhook: boolean;
  defaultWebhookPreview: string | null;
  cooldownMinutes: number;
  topN: number;
  updatedAt: string | null;
}

export interface DiscordJobRuleDto {
  jobId: SpotlightJobId;
  enabled: boolean;
  hasWebhook: boolean;
  webhookPreview: string | null;
  threadId: string | null;
  pushWeapon: boolean;
  weaponOp: SpotlightStatOp;
  weaponThreshold: number;
  weaponMaxPrice: number | null;
  pushArmour: boolean;
  armourOp: SpotlightStatOp;
  armourThreshold: number;
  armourMaxPrice: number | null;
  lastWeaponScannedAt: string | null;
  lastArmourScannedAt: string | null;
  lastTestSentAt: string | null;
  lastError: string | null;
  updatedAt: string | null;
}

export interface DiscordPushAdminState {
  config: DiscordPushConfigDto;
  jobs: DiscordJobRuleDto[];
}

export interface DiscordPushHistoryEntry {
  variantId: string;
  lastPushedPrice: number;
  lastPushedAt: string;
}

export interface SelectedDeal {
  variant: SpotlightVariant;
  reason: "new" | "price_drop" | "cooldown_elapsed";
  previousPrice?: number;
}

export function compactKoKey(koName: string): string {
  return koName.replace(/\s+/g, "").trim();
}

export function parseDiscordThreadId(
  raw: string | null | undefined,
): { ok: true; threadId: string | null } | { ok: false; error: string } {
  if (raw == null) return { ok: true, threadId: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, threadId: null };
  if (!DISCORD_SNOWFLAKE_RE.test(trimmed)) {
    return {
      ok: false,
      error: "子頻道 Thread ID 格式錯誤（須為 17~20 位純數字，請右鍵複製討論串 ID）。",
    };
  }
  return { ok: true, threadId: trimmed };
}

export function resolveJobWebhookTarget(
  defaultWebhookUrl: string | null,
  rule: { webhookUrl: string | null; threadId: string | null },
): { url: string; via: "job_webhook" | "default_webhook" } | null {
  const baseRaw = rule.webhookUrl?.trim() || defaultWebhookUrl?.trim() || "";
  if (!baseRaw) return null;
  const parsed = parseDiscordWebhookUrl(baseRaw);
  if (!parsed.ok) return null;

  const via: "job_webhook" | "default_webhook" = rule.webhookUrl?.trim()
    ? "job_webhook"
    : "default_webhook";
  const threadParsed = parseDiscordThreadId(rule.threadId);
  if (!threadParsed.ok) return null;

  const finalUrl = threadParsed.threadId
    ? `${parsed.url}?thread_id=${threadParsed.threadId}`
    : parsed.url;
  return { url: finalUrl, via };
}

export interface ScanTargetRule {
  jobId: SpotlightJobId;
  enabled: boolean;
  hasWebhook: boolean;
  pushWeapon: boolean;
  pushArmour: boolean;
  lastWeaponScannedAt: string | null;
  lastArmourScannedAt: string | null;
}

export interface NextScanTarget {
  jobId: SpotlightJobId;
  slot: SpotlightSlot;
}

/**
 * Picks the single stalest enabled (job, slot) target that has a resolvable webhook.
 * Never-scanned targets (null timestamp) come first; ties break by SPOTLIGHT_JOB_ORDER
 * and `weapon` before `armour_accessory`.
 */
export function pickNextScanTarget(
  rules: readonly ScanTargetRule[],
  hasDefaultWebhook: boolean,
): NextScanTarget | null {
  const byJob = new Map(rules.map((r) => [r.jobId, r]));
  let best: { jobId: SpotlightJobId; slot: SpotlightSlot; scannedMs: number } | null = null;

  for (const jobId of SPOTLIGHT_JOB_ORDER) {
    const rule = byJob.get(jobId);
    if (!rule || !rule.enabled) continue;
    if (!rule.hasWebhook && !hasDefaultWebhook) continue;

    const slots: Array<{ slot: SpotlightSlot; enabled: boolean; ts: string | null }> = [
      { slot: "weapon", enabled: rule.pushWeapon, ts: rule.lastWeaponScannedAt },
      { slot: "armour_accessory", enabled: rule.pushArmour, ts: rule.lastArmourScannedAt },
    ];

    for (const s of slots) {
      if (!s.enabled) continue;
      const ms = s.ts ? Date.parse(s.ts) : -Infinity;
      const normalizedMs = Number.isFinite(ms) ? ms : -Infinity;
      if (!best || normalizedMs < best.scannedMs) {
        best = { jobId, slot: s.slot, scannedMs: normalizedMs };
      }
    }
  }

  return best ? { jobId: best.jobId, slot: best.slot } : null;
}

/**
 * Filters by maxPrice, sorts cheapest-first, deduplicates ALL candidates against
 * discord_push_history, and then slices the top `topN` deals to push.
 */
export function selectDealsToPush(params: {
  variants: readonly SpotlightVariant[];
  historyByVariantId: ReadonlyMap<string, DiscordPushHistoryEntry>;
  maxPrice: number | null;
  topN: number;
  cooldownMinutes: number;
  nowMs: number;
}): SelectedDeal[] {
  const { variants, historyByVariantId, maxPrice, topN, cooldownMinutes, nowMs } = params;
  const cooldownMs = Math.max(1, cooldownMinutes) * 60_000;
  const limit = Math.max(1, Math.min(5, Math.trunc(topN)));

  const sorted = variants
    .filter((v) => maxPrice == null || v.minPrice <= maxPrice)
    .toSorted((a, b) => a.minPrice - b.minPrice || b.onSaleCount - a.onSaleCount);

  const selected: SelectedDeal[] = [];
  for (const variant of sorted) {
    const hist = historyByVariantId.get(variant.variantId);
    if (!hist) {
      selected.push({ variant, reason: "new" });
    } else if (variant.minPrice < hist.lastPushedPrice) {
      selected.push({
        variant,
        reason: "price_drop",
        previousPrice: hist.lastPushedPrice,
      });
    } else {
      const lastMs = Date.parse(hist.lastPushedAt);
      if (!Number.isFinite(lastMs) || nowMs - lastMs >= cooldownMs) {
        selected.push({ variant, reason: "cooldown_elapsed" });
      }
    }
    if (selected.length >= limit) break;
  }

  return selected;
}

export interface ClassifiedDiscordError {
  codeKey: string;
  userMessageZh: string;
  disableJob: boolean;
  disableDefaultWebhook: boolean;
}

export function classifyDiscordError(
  status: number,
  bodyText: string,
  via: "job_webhook" | "default_webhook",
): ClassifiedDiscordError {
  let discordCode: number | null = null;
  try {
    const parsed = JSON.parse(bodyText) as { code?: unknown };
    if (typeof parsed?.code === "number") discordCode = parsed.code;
  } catch {
    // Non-JSON error body
  }

  if (status === 400 && discordCode === 220001) {
    return {
      codeKey: "forum_requires_thread_id",
      userMessageZh: "此 Webhook 屬於 Discord 論壇頻道，請為該職業填寫子討論串的 Thread ID。",
      disableJob: false,
      disableDefaultWebhook: false,
    };
  }
  if ((status === 404 || status === 400) && (discordCode === 10003 || discordCode === 220003)) {
    return {
      codeKey: "thread_not_found",
      userMessageZh: "找不到指定的子討論串（Thread ID 不存在或不屬於此父頻道）。",
      disableJob: true,
      disableDefaultWebhook: false,
    };
  }
  if (status === 400 && discordCode === 50083) {
    return {
      codeKey: "thread_locked",
      userMessageZh: "指定的子討論串已封存或鎖定，無法推送訊息。",
      disableJob: true,
      disableDefaultWebhook: false,
    };
  }
  if (status === 401 || (status === 404 && discordCode === 10015)) {
    return {
      codeKey: "webhook_invalid",
      userMessageZh: "Discord Webhook 無效或已被刪除，請重新產生並更新。",
      disableJob: via === "job_webhook",
      disableDefaultWebhook: via === "default_webhook",
    };
  }
  if (status === 429) {
    return {
      codeKey: "discord_rate_limited",
      userMessageZh: "Discord 暫時限流（429），系統將於下次排程重試。",
      disableJob: false,
      disableDefaultWebhook: false,
    };
  }
  return {
    codeKey: `discord_http_${status}`,
    userMessageZh: `Discord 回傳錯誤（HTTP ${status}${discordCode ? ` / ${discordCode}` : ""}）。`,
    disableJob: false,
    disableDefaultWebhook: false,
  };
}

function formatMesoZh(val: number): string {
  if (val >= 1e8) return `${(val / 1e8).toFixed(2).replace(/\.?0+$/, "")} 億`;
  if (val >= 1e4) return `${(val / 1e4).toFixed(1).replace(/\.0$/, "")} 萬`;
  return val.toLocaleString("en-US");
}

export function buildSpotlightDiscordEmbeds(params: {
  jobId: SpotlightJobId;
  slot: SpotlightSlot;
  op: SpotlightStatOp;
  threshold: number;
  deals: readonly SelectedDeal[];
  resolveZhTwName: (koName: string) => string;
  avgPriceByVariantId?: ReadonlyMap<string, number | null>;
  publicAppUrl?: string;
  nowIso: string;
}): Array<Record<string, unknown>> {
  const {
    jobId,
    slot,
    op,
    threshold,
    deals,
    resolveZhTwName,
    avgPriceByVariantId,
    publicAppUrl,
    nowIso,
  } = params;
  const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
  const slotLabel = slot === "weapon" ? "武器" : "防具／飾品";
  const baseApp = publicAppUrl?.trim().replace(/\/+$/, "") || "";
  const opSym = SPOTLIGHT_STAT_OP_SYMBOLS[op];

  return deals.map(({ variant, reason, previousPrice }) => {
    const zhName = resolveZhTwName(variant.nameKo);
    const prefix = reason === "price_drop" ? "📉 降價撿便宜" : "🔥 撿便宜快報";
    const avg30 = avgPriceByVariantId?.get(variant.variantId) ?? null;

    const priceLine =
      reason === "price_drop" && previousPrice != null
        ? `**${formatMesoZh(variant.minPrice)}**（原 ${formatMesoZh(previousPrice)}）`
        : `**${formatMesoZh(variant.minPrice)}** (${variant.minPrice.toLocaleString("en-US")})`;

    const fields: Array<{ name: string; value: string; inline: boolean }> = [
      { name: "目前最低價", value: priceLine, inline: true },
      { name: "達標強度", value: `${variant.metricLabel}（門檻 ${opSym} ${threshold}）`, inline: true },
      { name: "在售件數", value: `${variant.onSaleCount} 件`, inline: true },
    ];

    if (avg30 != null && avg30 > 0) {
      const diffPct = Math.round(((variant.minPrice - avg30) / avg30) * 100);
      const diffText =
        diffPct <= 0 ? `低於均價 ${Math.abs(diffPct)}%` : `高於均價 ${diffPct}%`;
      fields.push({
        name: "30 日均價比對",
        value: `${diffText}（均價 ${formatMesoZh(avg30)}）`,
        inline: false,
      });
    }

    if (variant.potentials.length > 0) {
      const gradeTag = variant.gradeLabel ? `[${variant.gradeLabel}] ` : "";
      fields.push({
        name: "潛能明細",
        value: `${gradeTag}${variant.potentials.join(" / ")}`,
        inline: false,
      });
    }

    const fileParam = encodeURIComponent(`${variant.nameKo}.png`);
    const embed: Record<string, unknown> = {
      title: `${prefix}｜${jobLabel}・${slotLabel}：${zhName}`,
      color: reason === "price_drop" ? 0x15803d : 0xea580c,
      fields,
      thumbnail: {
        url: baseApp
          ? `${baseApp}/api/dict/image?file=${fileParam}`
          : `${UPSTREAM_IMAGE_HOST}/images/items/${fileParam}`,
      },
      footer: { text: `PUMS 交易所自動掃描・${jobLabel} ${slotLabel}` },
      timestamp: nowIso,
    };

    if (baseApp) {
      embed.url = `${baseApp}/?view=spotlight&job=${jobId}&slot=${slot}&op=${op}&pct=${threshold}`;
    }

    return embed;
  });
}
