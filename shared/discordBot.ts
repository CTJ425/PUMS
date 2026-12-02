import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  SPOTLIGHT_STAT_OP_SYMBOLS,
  defaultSpotlightThreshold,
  isSpotlightJobId,
  isSpotlightStatOp,
  maxSpotlightThreshold,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightStatOp,
  type SpotlightVariant,
} from "./spotlight.ts";

export const DISCORD_INTERACTION_TYPE = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
} as const;

export const DISCORD_RESPONSE_TYPE = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
} as const;

export const DISCORD_COMPONENT_TYPE = {
  ACTION_ROW: 1,
  BUTTON: 2,
  STRING_SELECT: 3,
} as const;

export const DISCORD_BUTTON_STYLE = {
  PRIMARY: 1,
  SECONDARY: 2,
  SUCCESS: 3,
  DANGER: 4,
  LINK: 5,
} as const;

export const DISCORD_MESSAGE_FLAG_EPHEMERAL = 64;

/**
 * Slash command definitions registered via `scripts/register-discord-commands.mjs`.
 */
export const DISCORD_SLASH_COMMANDS = [
  {
    name: "spotlight",
    description: "開啟各職業重點裝備最低價 TOP 10 互動選單（支援武器/防飾品切換與翻頁）",
    options: [
      {
        name: "job",
        description: "職業（預設劍士）",
        type: 3, // STRING
        required: false,
        choices: SPOTLIGHT_JOB_ORDER.map((id) => ({
          name: SPOTLIGHT_JOBS[id].labelZh,
          value: id,
        })),
      },
      {
        name: "slot",
        description: "部位（預設武器）",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "武器", value: "weapon" },
          { name: "防具／飾品", value: "armour_accessory" },
        ],
      },
      {
        name: "threshold",
        description: "門檻數值（武器為攻擊力，防飾品為主屬 %）",
        type: 4, // INTEGER
        required: false,
        min_value: 1,
        max_value: 150,
      },
      {
        name: "max_price",
        description: "最高單價上限（楓幣，選填）",
        type: 4, // INTEGER
        required: false,
        min_value: 1,
      },
    ],
  },
  {
    name: "price",
    description: "雙語搜尋交易所道具目前最低價與近 30 日均價",
    options: [
      {
        name: "query",
        description: "道具名稱關鍵字（繁中 / 簡中 / 英文 / 韓文）",
        type: 3, // STRING
        required: true,
      },
    ],
  },
  {
    name: "ask",
    description: "用自然語言快速查裝備排行榜或道具價格（免 LLM 規則解析）",
    options: [
      {
        name: "query",
        description: "例：法師武器 15以上 5億以下、弓箭手防具 20%、混沌卷軸 價格",
        type: 3, // STRING
        required: true,
      },
    ],
  },
] as const;

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Verifies Discord HTTP Interaction Ed25519 signature using Web Crypto API.
 */
export async function verifyDiscordSignature(params: {
  publicKeyHex: string;
  signatureHex: string;
  timestamp: string;
  rawBody: string;
}): Promise<boolean> {
  const { publicKeyHex, signatureHex, timestamp, rawBody } = params;
  if (!publicKeyHex || !signatureHex || !timestamp) return false;
  const pubBytes = hexToBytes(publicKeyHex);
  const sigBytes = hexToBytes(signatureHex);
  if (!pubBytes || pubBytes.length !== 32 || !sigBytes || sigBytes.length !== 64) {
    return false;
  }

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      pubBytes.buffer as ArrayBuffer,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const msg = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      sigBytes.buffer as ArrayBuffer,
      msg.buffer as ArrayBuffer,
    );
  } catch {
    return false;
  }
}

export interface SpotlightViewState {
  jobId: SpotlightJobId;
  slot: SpotlightSlot;
  op: SpotlightStatOp;
  threshold: number;
  maxPrice: number | null;
  page: 1 | 2;
}

/**
 * Encodes interactive component state into a compact Discord custom_id (<= 100 chars).
 * Format: `pums:sp:<action>:<job>:<slotShort>:<op>:<threshold>:<maxPriceOrEmpty>:<page>`
 */
export function encodeSpotlightCustomId(
  action: "job" | "slot" | "page" | "refresh",
  state: SpotlightViewState,
  targetVal?: string,
): string {
  const slotShort = state.slot === "weapon" ? "w" : "a";
  const maxStr = state.maxPrice != null && state.maxPrice > 0 ? String(state.maxPrice) : "";
  const base = `pums:sp:${action}:${state.jobId}:${slotShort}:${state.op}:${state.threshold}:${maxStr}:${state.page}`;
  return targetVal ? `${base}:${targetVal}` : base;
}

export interface DecodedSpotlightCustomId {
  action: "job" | "slot" | "page" | "refresh";
  state: SpotlightViewState;
  targetVal?: string;
}

export function decodeSpotlightCustomId(customId: string): DecodedSpotlightCustomId | null {
  const parts = customId.split(":");
  if (parts.length < 9 || parts[0] !== "pums" || parts[1] !== "sp") return null;
  const action = parts[2];
  if (action !== "job" && action !== "slot" && action !== "page" && action !== "refresh") {
    return null;
  }
  const jobId = parts[3];
  if (!isSpotlightJobId(jobId)) return null;
  const slot: SpotlightSlot = parts[4] === "a" ? "armour_accessory" : "weapon";
  const op = parts[5];
  if (!isSpotlightStatOp(op)) return null;
  const threshold = Number(parts[6]);
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > maxSpotlightThreshold(jobId, slot)) {
    return null;
  }
  const maxPrice = parts[7] ? Number(parts[7]) : null;
  if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice < 0)) {
    return null;
  }
  const page: 1 | 2 = parts[8] === "2" ? 2 : 1;
  const targetVal = parts[9] || undefined;

  return {
    action,
    state: { jobId, slot, op, threshold, maxPrice, page },
    targetVal,
  };
}

export function applySpotlightInteraction(
  decoded: DecodedSpotlightCustomId,
  selectedValues?: readonly string[],
): SpotlightViewState {
  const next: SpotlightViewState = { ...decoded.state };

  if (decoded.action === "job") {
    const picked = selectedValues?.[0];
    if (picked && isSpotlightJobId(picked)) {
      next.jobId = picked;
      next.threshold = defaultSpotlightThreshold(picked, next.slot);
      next.page = 1;
    }
  } else if (decoded.action === "slot") {
    const nextSlot: SpotlightSlot = decoded.targetVal === "a" ? "armour_accessory" : "weapon";
    if (nextSlot !== next.slot) {
      next.slot = nextSlot;
      next.threshold = defaultSpotlightThreshold(next.jobId, nextSlot);
      next.page = 1;
    }
  } else if (decoded.action === "page") {
    next.page = decoded.targetVal === "2" ? 2 : 1;
  }

  return next;
}

export function buildSpotlightComponents(
  state: SpotlightViewState,
  totalCount: number,
  publicAppUrl?: string,
): Array<Record<string, unknown>> {
  const hasPage2 = totalCount > 5;
  const jobSelect = {
    type: DISCORD_COMPONENT_TYPE.STRING_SELECT,
    custom_id: encodeSpotlightCustomId("job", state),
    placeholder: `選擇職業（目前：${SPOTLIGHT_JOBS[state.jobId].labelZh}）`,
    options: SPOTLIGHT_JOB_ORDER.map((id) => ({
      label: SPOTLIGHT_JOBS[id].labelZh,
      value: id,
      description: `主屬：${SPOTLIGHT_JOBS[id].stats.map((s) => s.statLabel).join(" / ")}`,
      default: id === state.jobId,
    })),
  };

  const buttons: Array<Record<string, unknown>> = [
    {
      type: DISCORD_COMPONENT_TYPE.BUTTON,
      style: state.slot === "weapon" ? DISCORD_BUTTON_STYLE.PRIMARY : DISCORD_BUTTON_STYLE.SECONDARY,
      label: "武器",
      custom_id: encodeSpotlightCustomId("slot", state, "w"),
    },
    {
      type: DISCORD_COMPONENT_TYPE.BUTTON,
      style:
        state.slot === "armour_accessory"
          ? DISCORD_BUTTON_STYLE.PRIMARY
          : DISCORD_BUTTON_STYLE.SECONDARY,
      label: "防具／飾品",
      custom_id: encodeSpotlightCustomId("slot", state, "a"),
    },
    {
      type: DISCORD_COMPONENT_TYPE.BUTTON,
      style: state.page === 1 ? DISCORD_BUTTON_STYLE.SUCCESS : DISCORD_BUTTON_STYLE.SECONDARY,
      label: "#1–#5",
      custom_id: encodeSpotlightCustomId("page", state, "1"),
      disabled: state.page === 1,
    },
    {
      type: DISCORD_COMPONENT_TYPE.BUTTON,
      style: state.page === 2 ? DISCORD_BUTTON_STYLE.SUCCESS : DISCORD_BUTTON_STYLE.SECONDARY,
      label: "#6–#10",
      custom_id: encodeSpotlightCustomId("page", state, "2"),
      disabled: !hasPage2 || state.page === 2,
    },
  ];

  const baseApp = publicAppUrl?.trim().replace(/\/+$/, "") || "";
  if (baseApp) {
    buttons.push({
      type: DISCORD_COMPONENT_TYPE.BUTTON,
      style: DISCORD_BUTTON_STYLE.LINK,
      label: "網頁版",
      url: `${baseApp}/?view=spotlight&job=${state.jobId}&slot=${state.slot}&op=${state.op}&pct=${state.threshold}`,
    });
  } else {
    buttons.push({
      type: DISCORD_COMPONENT_TYPE.BUTTON,
      style: DISCORD_BUTTON_STYLE.SECONDARY,
      label: "重整",
      custom_id: encodeSpotlightCustomId("refresh", state),
    });
  }

  return [
    { type: DISCORD_COMPONENT_TYPE.ACTION_ROW, components: [jobSelect] },
    { type: DISCORD_COMPONENT_TYPE.ACTION_ROW, components: buttons },
  ];
}

export function formatMesosCompact(price: number): string {
  if (!Number.isFinite(price)) return "-";
  if (price >= 100_000_000) {
    const e = price / 100_000_000;
    return `${Number(e.toFixed(2))} 億`;
  }
  if (price >= 10_000) {
    const w = price / 10_000;
    return `${Number(w.toFixed(1))} 萬`;
  }
  return price.toLocaleString("en-US");
}

export function buildBotSpotlightMessage(params: {
  state: SpotlightViewState;
  variants: readonly SpotlightVariant[];
  resolveZhTwName: (koName: string) => string;
  boardUrl?: string;
  snapshotTimeLabel: string;
  staleWarning?: boolean;
  publicAppUrl?: string;
  nowIso: string;
  querySummary?: string;
}): Record<string, unknown> {
  const {
    state,
    variants,
    resolveZhTwName,
    boardUrl,
    snapshotTimeLabel,
    staleWarning = false,
    publicAppUrl,
    nowIso,
    querySummary,
  } = params;

  const jobLabel = SPOTLIGHT_JOBS[state.jobId].labelZh;
  const slotLabel = state.slot === "weapon" ? "武器" : "防具／飾品";
  const opSym = SPOTLIGHT_STAT_OP_SYMBOLS[state.op];
  const metricUnit = state.slot === "weapon" ? "" : "%";
  const top10 = variants.slice(0, 10);
  const startIdx = state.page === 2 && top10.length > 5 ? 5 : 0;
  const pageItems = top10.slice(startIdx, startIdx + 5);
  const rankRange =
    pageItems.length > 0 ? `#${startIdx + 1}–#${startIdx + pageItems.length}` : "無符合商品";

  const lines: string[] = [];
  if (querySummary) {
    lines.push(`🔎 解析條件：\`${querySummary}\``);
  }
  if (state.maxPrice != null) {
    lines.push(`💰 價格上限：**${formatMesosCompact(state.maxPrice)}** 楓幣`);
  }

  if (pageItems.length === 0) {
    lines.push("目前快照中無符合條件的在售裝備，請切換職業／部位或放寬門檻。");
  } else {
    lines.push(
      ...pageItems.map((v, i) => {
        const rank = startIdx + i + 1;
        const name = resolveZhTwName(v.nameKo);
        const grade = v.gradeLabel ? `[${v.gradeLabel}] ` : "";
        return `**#${rank}** ${grade}${name}｜${v.metricLabel}｜**${formatMesosCompact(v.minPrice)}**（在售 ${v.onSaleCount}）`;
      }),
    );
  }

  const embed: Record<string, unknown> = {
    title: `📊 ${jobLabel}・${slotLabel} 最低價 TOP 10（${rankRange}）`,
    description: lines.join("\n"),
    color: state.slot === "weapon" ? 0xd97706 : 0x2563eb,
    footer: {
      text: staleWarning
        ? `⚠️ 快照較舊（${snapshotTimeLabel}）｜規則：${opSym} ${state.threshold}${metricUnit}`
        : `快照 ${snapshotTimeLabel}｜規則：${opSym} ${state.threshold}${metricUnit}｜共 ${top10.length} 筆`,
    },
    timestamp: nowIso,
  };

  if (boardUrl && pageItems.length > 0) {
    embed.image = { url: boardUrl };
  }

  return {
    embeds: [embed],
    components: buildSpotlightComponents(state, top10.length, publicAppUrl),
  };
}

export interface BotPriceResultItem {
  nameZh: string;
  nameKo: string;
  minPrice: number;
  onSaleCount: number;
  avgPrice30d: number | null;
  subTypeLabel?: string;
}

export function buildBotPriceMessage(params: {
  query: string;
  items: readonly BotPriceResultItem[];
  maxPrice?: number | null;
  publicAppUrl?: string;
  nowIso: string;
}): Record<string, unknown> {
  const { query, items, maxPrice, publicAppUrl, nowIso } = params;
  const baseApp = publicAppUrl?.trim().replace(/\/+$/, "") || "";

  const filtered = maxPrice != null ? items.filter((it) => it.minPrice <= maxPrice) : items;
  const top = filtered.slice(0, 10);

  const lines =
    top.length === 0
      ? [
          `找不到符合「**${query}**」${maxPrice != null ? `（上限 ${formatMesosCompact(maxPrice)}）` : ""}的在售商品。`,
          "建議使用更精簡的繁中／韓文關鍵字，或點下方按鈕到網頁版搜尋。",
        ]
      : top.map((it, idx) => {
          let spread = "";
          if (it.avgPrice30d != null && it.avgPrice30d > 0) {
            const pct = Math.round(((it.minPrice - it.avgPrice30d) / it.avgPrice30d) * 100);
            const sign = pct > 0 ? "+" : "";
            spread = `｜30日均 ${formatMesosCompact(it.avgPrice30d)} (${sign}${pct}%)`;
          }
          const sub = it.subTypeLabel ? ` [${it.subTypeLabel}]` : "";
          return `**#${idx + 1}** ${it.nameZh}${sub}｜**${formatMesosCompact(it.minPrice)}**（在售 ${it.onSaleCount}）${spread}`;
        });

  const embed: Record<string, unknown> = {
    title: `🔍 交易所即時查價｜${query}`,
    description: lines.join("\n"),
    color: 0x0ea5e9,
    footer: {
      text: `PUMS 雙語即時查價｜顯示前 ${top.length} 筆最低價結果`,
    },
    timestamp: nowIso,
  };

  const components: Array<Record<string, unknown>> = [];
  if (baseApp) {
    components.push({
      type: DISCORD_COMPONENT_TYPE.ACTION_ROW,
      components: [
        {
          type: DISCORD_COMPONENT_TYPE.BUTTON,
          style: DISCORD_BUTTON_STYLE.LINK,
          label: "前往網頁版看完整明細",
          url: `${baseApp}/?q=${encodeURIComponent(query)}`,
        },
      ],
    });
  }

  return {
    embeds: [embed],
    ...(components.length > 0 ? { components } : {}),
  };
}
