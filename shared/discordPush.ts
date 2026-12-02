import { CATEGORY_LABELS_ZHTW } from "./categories.ts";
import { parseDiscordWebhookUrl } from "./discord.ts";
import { parseEquipmentMetadata } from "./extraKeys.ts";
import type { TooltipCardPayload, Top5BoardItem, Top5BoardPayload } from "./tooltipCard.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  SPOTLIGHT_STAT_OP_SYMBOLS,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightStatOp,
  type SpotlightVariant,
} from "./spotlight.ts";

export const UPSTREAM_IMAGE_HOST = "https://rebirth-maple.com";

export interface DiscordPushConfigDto {
  enabled: boolean;
  cooldownMinutes: number;
  topN: number;
  pushOnPriceDrop: boolean;
  minDropPct: number;
  summaryEnabled: boolean;
  summaryHoursTw: number[];
  summaryReplacePrevious: boolean;
  summaryTopN?: 5 | 10;
  updatedAt: string | null;
}

export interface DiscordJobRuleDto {
  jobId: SpotlightJobId;
  enabled: boolean;
  hasWebhook: boolean;
  webhookPreview: string | null;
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

export function resolveJobWebhookTarget(webhookUrl: string | null | undefined): string | null {
  const raw = webhookUrl?.trim() || "";
  if (!raw) return null;
  const parsed = parseDiscordWebhookUrl(raw);
  return parsed.ok ? parsed.url : null;
}

export function extractWebhookId(webhookUrl: string | null | undefined): string | null {
  const raw = webhookUrl?.trim() || "";
  if (!raw) return null;
  const parsed = parseDiscordWebhookUrl(raw);
  return parsed.ok ? parsed.webhookId : null;
}

export function buildRuleSignature(rule: {
  weaponOp: SpotlightStatOp;
  weaponThreshold: number;
  weaponMaxPrice: number | null;
  armourOp: SpotlightStatOp;
  armourThreshold: number;
  armourMaxPrice: number | null;
}): string {
  return `${rule.weaponOp}:${rule.weaponThreshold}:${rule.weaponMaxPrice ?? ""}|${rule.armourOp}:${rule.armourThreshold}:${rule.armourMaxPrice ?? ""}`;
}

export interface ScanTargetRule {
  jobId: SpotlightJobId;
  enabled: boolean;
  hasWebhook: boolean;
  pushWeapon: boolean;
  pushArmour: boolean;
  lastWeaponScannedAt: string | null;
  lastArmourScannedAt: string | null;
  weaponSweepComplete?: boolean;
  armourSweepComplete?: boolean;
  weaponPriorityWarm?: boolean;
  armourPriorityWarm?: boolean;
}

export interface NextScanTarget {
  jobId: SpotlightJobId;
  slot: SpotlightSlot;
}

/**
 * Picks the highest-priority enabled (job, slot) target that has a configured job webhook.
 * Priority tiers:
 *   0: Incomplete multi-tick sweep (sweepComplete === false)
 *   1: Pre-summary priority warming (priorityWarm === true)
 *   2: Normal rotation (stalest timestamp first)
 * Ties break by stalest scanned timestamp (null first), SPOTLIGHT_JOB_ORDER, and weapon before armour.
 */
export function pickNextScanTarget(rules: readonly ScanTargetRule[]): NextScanTarget | null {
  const byJob = new Map(rules.map((r) => [r.jobId, r]));
  let best: {
    jobId: SpotlightJobId;
    slot: SpotlightSlot;
    tier: number;
    scannedMs: number;
  } | null = null;

  for (const jobId of SPOTLIGHT_JOB_ORDER) {
    const rule = byJob.get(jobId);
    if (!rule || !rule.enabled || !rule.hasWebhook) continue;

    const slots: Array<{
      slot: SpotlightSlot;
      enabled: boolean;
      ts: string | null;
      sweepComplete: boolean;
      priorityWarm: boolean;
    }> = [
      {
        slot: "weapon",
        enabled: rule.pushWeapon,
        ts: rule.lastWeaponScannedAt,
        sweepComplete: rule.weaponSweepComplete ?? true,
        priorityWarm: rule.weaponPriorityWarm ?? false,
      },
      {
        slot: "armour_accessory",
        enabled: rule.pushArmour,
        ts: rule.lastArmourScannedAt,
        sweepComplete: rule.armourSweepComplete ?? true,
        priorityWarm: rule.armourPriorityWarm ?? false,
      },
    ];

    for (const s of slots) {
      if (!s.enabled) continue;
      const tier = !s.sweepComplete ? 0 : s.priorityWarm ? 1 : 2;
      const ms = s.ts ? Date.parse(s.ts) : -Infinity;
      const normalizedMs = Number.isFinite(ms) ? ms : -Infinity;
      if (
        !best ||
        tier < best.tier ||
        (tier === best.tier && normalizedMs < best.scannedMs)
      ) {
        best = { jobId, slot: s.slot, tier, scannedMs: normalizedMs };
      }
    }
  }

  return best ? { jobId: best.jobId, slot: best.slot } : null;
}

/**
 * Filters by maxPrice, sorts cheapest-first, deduplicates ALL candidates against
 * discord_push_history, and then slices the top `topN` deals to push.
 * By default (`pushOnPriceDrop = false`), every previously pushed variant is strictly skipped.
 */
export function selectDealsToPush(params: {
  variants: readonly SpotlightVariant[];
  historyByVariantId: ReadonlyMap<string, DiscordPushHistoryEntry>;
  maxPrice: number | null;
  topN: number;
  cooldownMinutes: number;
  nowMs: number;
  pushOnPriceDrop?: boolean;
  minPriceDropPct?: number;
  repushOnCooldown?: boolean;
}): SelectedDeal[] {
  const {
    variants,
    historyByVariantId,
    maxPrice,
    topN,
    cooldownMinutes,
    nowMs,
    pushOnPriceDrop = false,
    minPriceDropPct = 0.05,
    repushOnCooldown = false,
  } = params;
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
    } else if (
      pushOnPriceDrop &&
      variant.minPrice <= Math.floor(hist.lastPushedPrice * (1 - minPriceDropPct))
    ) {
      selected.push({
        variant,
        reason: "price_drop",
        previousPrice: hist.lastPushedPrice,
      });
    } else if (repushOnCooldown) {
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
}

export function classifyDiscordError(status: number, bodyText: string): ClassifiedDiscordError {
  let discordCode: number | null = null;
  try {
    const parsed = JSON.parse(bodyText) as { code?: unknown };
    if (typeof parsed?.code === "number") discordCode = parsed.code;
  } catch {
    // Non-JSON error body
  }

  const trimmed = bodyText.trim();
  const isHtmlOrCf =
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed) ||
    /\bcloudflare\b/i.test(trimmed);

  if (status === 401 || (status === 404 && discordCode === 10015)) {
    return {
      codeKey: "webhook_invalid",
      userMessageZh: "Discord Webhook 無效或已被刪除，請重新產生並更新。",
      disableJob: true,
    };
  }
  if (status === 429 || /\berror\s*1015\b/i.test(trimmed)) {
    return {
      codeKey: "discord_rate_limited",
      userMessageZh: "Discord 暫時限流（429 / CF 1015），系統將於下次排程重試。",
      disableJob: false,
    };
  }
  if ((status === 403 && isHtmlOrCf) || /\berror\s*1010\b/i.test(trimmed)) {
    return {
      codeKey: "discord_cf_blocked",
      userMessageZh: "Discord 邊緣防護暫時攔截請求（HTTP 403 / Cloudflare），請稍後再試。",
      disableJob: false,
    };
  }
  if (status >= 500) {
    return {
      codeKey: `discord_http_${status}`,
      userMessageZh: `Discord 伺服器暫時異常（HTTP ${status}），請稍後再試。`,
      disableJob: false,
    };
  }
  return {
    codeKey: `discord_http_${status}`,
    userMessageZh: `Discord 回傳錯誤（HTTP ${status}${discordCode ? ` / ${discordCode}` : ""}）。`,
    disableJob: false,
  };
}

function formatMesoZh(val: number): string {
  if (val >= 1e8) return `${(val / 1e8).toFixed(2).replace(/\.?0+$/, "")} 億`;
  if (val >= 1e4) return `${(val / 1e4).toFixed(1).replace(/\.0$/, "")} 萬`;
  return val.toLocaleString("en-US");
}

function summarizeScrollAndCraft(variant: SpotlightVariant): {
  summary: string;
  isCrafted: boolean;
  stats: string[];
} {
  const meta = parseEquipmentMetadata(variant.extra);
  const parts: string[] = [];
  if (meta.upgradeRemaining != null) {
    parts.push(`可用 ${meta.upgradeRemaining} 卷`);
  }
  if (meta.scrollApplied != null && meta.scrollApplied > 0) {
    parts.push(`已衝 +${meta.scrollApplied}`);
  } else if (meta.scrollAttempts != null && meta.scrollAttempts > 0) {
    parts.push(`已衝 ${meta.scrollAttempts} 次`);
  }
  if (meta.makerGemCodes.length > 0) {
    parts.push(`結晶加工 ${meta.makerGemCodes.length} 顆`);
  } else if (meta.isCrafted) {
    parts.push("已加工");
  } else {
    parts.push("未加工");
  }
  if (meta.refined != null) {
    parts.push(`精煉 +${meta.refined}`);
  }
  return {
    summary: parts.join("・"),
    isCrafted: meta.isCrafted,
    stats: meta.stats,
  };
}

export function buildDealTooltipPayload(params: {
  deal: SelectedDeal;
  slot: SpotlightSlot;
  resolveZhTwName: (koName: string) => string;
  avgPrice?: number | null;
}): TooltipCardPayload {
  const { deal, slot, resolveZhTwName, avgPrice } = params;
  const { variant, reason, previousPrice } = deal;
  const slotLabel = slot === "weapon" ? "武器" : "防具／飾品";
  const subTypeLabel = (variant.subType && CATEGORY_LABELS_ZHTW[variant.subType]) || slotLabel;
  const { summary, isCrafted, stats } = summarizeScrollAndCraft(variant);
  const zhName = resolveZhTwName(variant.nameKo);

  return {
    t: zhName,
    ...(variant.gradeLabel ? { g: variant.gradeLabel } : {}),
    st: subTypeLabel,
    j: variant.jobs,
    p: variant.minPrice,
    ...(reason === "price_drop" && previousPrice != null ? { pp: previousPrice } : {}),
    ...(avgPrice != null && avgPrice > 0 ? { a: Math.trunc(avgPrice) } : {}),
    c: variant.onSaleCount,
    m: variant.metricLabel,
    sc: summary,
    ...(isCrafted ? { cr: true } : {}),
    bs: stats.slice(0, 10),
    pt: variant.potentials.slice(0, 4),
    ic: variant.itemCode ? `${variant.nameKo}_${variant.itemCode}.png` : `${variant.nameKo}.png`,
    ko: variant.nameKo,
    ...(variant.itemCode ? { cd: variant.itemCode } : {}),
  };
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
  tooltipUrlsByVariantId?: ReadonlyMap<string, string>;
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
    tooltipUrlsByVariantId,
    nowIso,
  } = params;
  const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
  const slotLabel = slot === "weapon" ? "武器" : "防具／飾品";
  const baseApp = publicAppUrl?.trim().replace(/\/+$/, "") || "";
  const opSym = SPOTLIGHT_STAT_OP_SYMBOLS[op];

  return deals.map(({ variant, reason, previousPrice }) => {
    const zhName = resolveZhTwName(variant.nameKo);
    const prefix = reason === "price_drop" ? "📉 降價撿便宜" : "🔥 撿便宜快報";
    const tooltipUrl = tooltipUrlsByVariantId?.get(variant.variantId);

    if (tooltipUrl) {
      const embed: Record<string, unknown> = {
        title: `${prefix}｜${jobLabel}・${slotLabel}：${zhName}`,
        color: reason === "price_drop" ? 0x15803d : 0xea580c,
        image: { url: tooltipUrl },
        footer: { text: `PUMS 交易所自動掃描・${jobLabel} ${slotLabel}` },
        timestamp: nowIso,
      };
      if (baseApp) {
        embed.url = `${baseApp}/?view=spotlight&job=${jobId}&slot=${slot}&op=${op}&pct=${threshold}`;
      }
      return embed;
    }

    const avg30 = avgPriceByVariantId?.get(variant.variantId) ?? null;
    const subTypeLabel = (variant.subType && CATEGORY_LABELS_ZHTW[variant.subType]) || slotLabel;
    const { summary: scrollCraftText, stats } = summarizeScrollAndCraft(variant);

    const priceLine =
      reason === "price_drop" && previousPrice != null
        ? `**${formatMesoZh(variant.minPrice)}**（原 ${formatMesoZh(previousPrice)}）`
        : `**${formatMesoZh(variant.minPrice)}** (${variant.minPrice.toLocaleString("en-US")})`;

    const fields: Array<{ name: string; value: string; inline: boolean }> = [
      { name: "目前最低價", value: priceLine, inline: true },
      { name: "裝備部位", value: subTypeLabel, inline: true },
      { name: "在售件數", value: `${variant.onSaleCount} 件`, inline: true },
      { name: "達標強度", value: `${variant.metricLabel}（門檻 ${opSym} ${threshold}）`, inline: true },
      { name: "卷軸／加工", value: scrollCraftText, inline: true },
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

    if (stats.length > 0) {
      fields.push({
        name: "基礎能力",
        value: stats.join(" / ").slice(0, 1024),
        inline: false,
      });
    }

    if (variant.potentials.length > 0) {
      const gradeTag = variant.gradeLabel ? `[${variant.gradeLabel}] ` : "";
      fields.push({
        name: "潛能明細",
        value: `${gradeTag}${variant.potentials.join(" / ")}`.slice(0, 1024),
        inline: false,
      });
    }

    const fileName = variant.itemCode
      ? `${variant.nameKo}_${variant.itemCode}.png`
      : `${variant.nameKo}.png`;
    const fileParam = encodeURIComponent(fileName);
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

export interface TaiwanTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  slotKey: string;
  timeLabel: string;
}

const TW_OFFSET_MS = 8 * 60 * 60 * 1000;

export function getTaiwanTimeParts(nowMs: number): TaiwanTimeParts {
  const tw = new Date(nowMs + TW_OFFSET_MS);
  const year = tw.getUTCFullYear();
  const month = tw.getUTCMonth() + 1;
  const day = tw.getUTCDate();
  const hour = tw.getUTCHours();
  const minute = tw.getUTCMinutes();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return {
    year,
    month,
    day,
    hour,
    minute,
    slotKey: `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}`,
    timeLabel: `${pad2(hour)}:${pad2(minute)} TST`,
  };
}

/**
 * Returns true when `nowMs` is within [T - windowMinutes, T) of any scheduled Taiwan hour.
 */
export function isWithinPreSummaryWindow(
  nowMs: number,
  summaryHoursTw: readonly number[],
  windowMinutes = 16,
): boolean {
  if (!summaryHoursTw.length) return false;
  const { hour, minute } = getTaiwanTimeParts(nowMs);
  const nextHour = (hour + 1) % 24;
  return summaryHoursTw.includes(nextHour) && minute >= 60 - windowMinutes;
}

function compactScrollCraftForBoard(variant: SpotlightVariant): string {
  const meta = parseEquipmentMetadata(variant.extra);
  const parts: string[] = [];
  if (meta.upgradeRemaining != null) parts.push(`餘${meta.upgradeRemaining}卷`);
  if (meta.scrollApplied != null && meta.scrollApplied > 0) {
    parts.push(`+${meta.scrollApplied}`);
  }
  if (meta.makerGemCodes.length > 0 || meta.isCrafted) parts.push("加工");
  return parts.join("/") || "未加工";
}

export function buildTop5BoardPayload(params: {
  jobId: SpotlightJobId;
  slot: SpotlightSlot;
  op: SpotlightStatOp;
  threshold: number;
  variants: readonly SpotlightVariant[];
  resolveZhTwName: (koName: string) => string;
  avgPriceByVariantId?: ReadonlyMap<string, number | null>;
  previousTop5Prices?: Readonly<Record<string, number>> | null;
  previousRank1VariantId?: string | null;
  snapshotTimeLabel: string;
  rankOffset?: number;
}): Top5BoardPayload {
  const {
    jobId,
    slot,
    op,
    threshold,
    variants,
    resolveZhTwName,
    avgPriceByVariantId,
    previousTop5Prices,
    previousRank1VariantId,
    snapshotTimeLabel,
    rankOffset = 0,
  } = params;
  const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
  const slotLabel = slot === "weapon" ? "武器" : "防具／飾品";
  const metricPrefix =
    slot === "weapon"
      ? jobId === "magician"
        ? "魔攻"
        : "物攻"
      : SPOTLIGHT_JOBS[jobId].stats.map((s) => s.statLabel).join("/");
  const opSym = SPOTLIGHT_STAT_OP_SYMBOLS[op];
  const ruleText =
    slot === "weapon"
      ? `${metricPrefix} ${opSym} ${threshold}`
      : `${metricPrefix} ${opSym} ${threshold}%`;

  const hasPrev = Boolean(previousTop5Prices && Object.keys(previousTop5Prices).length > 0);

  const items: Top5BoardItem[] = variants.slice(0, 5).map((v, idx) => {
    const rank = rankOffset + idx + 1;
    const prevPrice = previousTop5Prices?.[v.variantId];
    let tag: Top5BoardItem["tag"] = "HOLD";
    let dropPct: number | undefined;
    if (hasPrev) {
      if (prevPrice == null) {
        tag = "NEW";
      } else if (v.minPrice < prevPrice && prevPrice > 0) {
        const pct = Math.round(((prevPrice - v.minPrice) / prevPrice) * 100);
        if (pct >= 1) {
          tag = "DROP";
          dropPct = pct;
        } else if (rank === 1 && previousRank1VariantId === v.variantId) {
          tag = "CROWN";
        }
      } else if (rank === 1 && previousRank1VariantId === v.variantId) {
        tag = "CROWN";
      }
    }
    const avg30 = avgPriceByVariantId?.get(v.variantId) ?? null;
    const subTypeLabel = (v.subType && CATEGORY_LABELS_ZHTW[v.subType]) || slotLabel;

    return {
      r: rank,
      t: resolveZhTwName(v.nameKo),
      ...(v.gradeLabel ? { g: v.gradeLabel } : {}),
      st: subTypeLabel,
      p: v.minPrice,
      ...(avg30 != null && avg30 > 0 ? { a: Math.trunc(avg30) } : {}),
      c: v.onSaleCount,
      m: v.metricLabel,
      sc: compactScrollCraftForBoard(v),
      pt: v.potentials.slice(0, 2).join(" / "),
      ...(tag !== "HOLD" ? { tag } : {}),
      ...(dropPct != null ? { dropPct } : {}),
      ic: v.itemCode ? `${v.nameKo}_${v.itemCode}.png` : `${v.nameKo}.png`,
      ko: v.nameKo,
      ...(v.itemCode ? { cd: v.itemCode } : {}),
    };
  });

  return {
    jb: jobLabel,
    sl: slotLabel,
    ru: ruleText,
    ts: snapshotTimeLabel,
    it: items,
  };
}

export function buildSummaryDiscordEmbed(params: {
  jobId: SpotlightJobId;
  slot: SpotlightSlot;
  op: SpotlightStatOp;
  threshold: number;
  boardUrl?: string;
  itemCount: number;
  staleWarning?: boolean;
  publicAppUrl?: string;
  nowIso: string;
  summaryTopN?: 5 | 10;
  rankRange?: string;
}): Record<string, unknown> {
  const {
    jobId,
    slot,
    op,
    threshold,
    boardUrl,
    itemCount,
    staleWarning = false,
    publicAppUrl,
    nowIso,
    summaryTopN = 5,
    rankRange,
  } = params;
  const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
  const slotLabel = slot === "weapon" ? "武器" : "防具／飾品";
  const baseApp = publicAppUrl?.trim().replace(/\/+$/, "") || "";
  const rangeSuffix = rankRange ? ` (${rankRange})` : "";
  const footerNote = staleWarning
    ? `⚠️ 快照超過 60 分鐘未更新・PUMS 交易所定時排行榜`
    : `PUMS 交易所定時最低價 TOP ${summaryTopN}${rangeSuffix}・${jobLabel} ${slotLabel}`;

  const embed: Record<string, unknown> = {
    title: `📊 定時 TOP ${summaryTopN} 最低價${rangeSuffix}｜${jobLabel}・${slotLabel}`,
    color: slot === "weapon" ? 0xd97706 : 0x2563eb,
    footer: { text: footerNote },
    timestamp: nowIso,
  };

  if (itemCount === 0) {
    embed.description = "目前無符合設定門檻與價格上限之在售裝備。";
  } else if (boardUrl) {
    embed.image = { url: boardUrl };
  } else {
    embed.description = `目前共有 ${itemCount} 件符合門檻之最低價裝備（請點擊標題前往網站檢視完整排行榜）。`;
  }

  if (baseApp) {
    embed.url = `${baseApp}/?view=spotlight&job=${jobId}&slot=${slot}&op=${op}&pct=${threshold}`;
  }

  return embed;
}
