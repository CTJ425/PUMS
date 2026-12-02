import {
  defaultSpotlightThreshold,
  maxSpotlightThreshold,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightStatOp,
} from "./spotlight.ts";

export type ParsedDiscordQuery =
  | {
      kind: "spotlight";
      jobId: SpotlightJobId;
      slot: SpotlightSlot;
      op: SpotlightStatOp;
      threshold: number;
      maxPrice: number | null;
      page: 1 | 2;
      summary: string;
    }
  | {
      kind: "price";
      query: string;
      maxPrice: number | null;
      summary: string;
    }
  | {
      kind: "help";
      reason: string;
    };

const JOB_PATTERNS: ReadonlyArray<{ jobId: SpotlightJobId; patterns: RegExp[] }> = [
  { jobId: "warrior", patterns: [/劍士|剑士|戰士|战士|英雄|聖騎士|黑騎士|warrior/i] },
  { jobId: "archer", patterns: [/弓箭手|弓手|箭神|神射手|archer|bowman/i] },
  { jobId: "thief", patterns: [/盜賊|盗贼|標賊|鏢賊|刀賊|夜使者|暗影神偷|thief/i] },
  { jobId: "magician", patterns: [/法師|法师|魔導|主教|火毒|冰雷|magician|mage/i] },
  { jobId: "pirate", patterns: [/海盜|海盗|拳霸|槍神|pirate/i] },
];

const WEAPON_PATTERN = /武器|物攻|魔攻|攻擊|攻击|短杖|長杖|單手劍|雙手劍|矛|長槍|火槍|弓(?!箭手|手)|弩|拳套|短劍|指虎|weapon|atk|att/i;
const ARMOUR_PATTERN = /防具|飾品|饰品|裝備|装备|主屬|主属|頭盔|套服|上衣|下衣|鞋子|手套|披風|耳環|項鍊|戒指|腰帶|臉飾|眼飾|armour|armor|accessory/i;

function detectJob(text: string): SpotlightJobId | null {
  for (const entry of JOB_PATTERNS) {
    if (entry.patterns.some((re) => re.test(text))) {
      return entry.jobId;
    }
  }
  return null;
}

function detectSlot(text: string): SpotlightSlot {
  const hasArmour = ARMOUR_PATTERN.test(text);
  const hasWeapon = WEAPON_PATTERN.test(text);
  if (hasArmour && !hasWeapon) return "armour_accessory";
  if (hasWeapon && !hasArmour) return "weapon";
  // If user writes e.g. "法師 15%" (with explicit %) and no weapon keyword, treat as armour_accessory
  if (/%/.test(text) && !hasWeapon) return "armour_accessory";
  return "weapon";
}

function parseMaxPrice(text: string): { maxPrice: number | null; matchedText: string | null } {
  // Match Chinese/gaming shorthand with units: e.g. "5億以下", "2.5e以內", "5000萬", "3000w以下"
  const unitRe = /(\d+(?:\.\d+)?)\s*(億|亿|e|萬|万|w)\s*(?:以下|以內|以内|內|内|楓幣|枫币|mesos?)?/i;
  const mUnit = text.match(unitRe);
  if (mUnit) {
    const num = Number(mUnit[1]);
    const unit = mUnit[2].toLowerCase();
    if (Number.isFinite(num) && num > 0) {
      const mult = unit === "億" || unit === "亿" || unit === "e" ? 100_000_000 : 10_000;
      const val = Math.round(num * mult);
      if (val > 0 && val <= 9_000_000_000_000) {
        return { maxPrice: val, matchedText: mUnit[0] };
      }
    }
  }

  // Match raw integer price when accompanied by budget/price keywords: e.g. "50000000以下" or "預算 50,000,000"
  const rawRe = /(?:預算|预算|價格|价格|<=|以下|以內|以内)?\s*(\d{1,3}(?:,\d{3}){2,}|\d{6,13})\s*(?:楓幣|枫币|以下|以內|以内|內|内)?/i;
  const mRaw = text.match(rawRe);
  if (mRaw) {
    const val = Number(mRaw[1].replace(/,/g, ""));
    if (Number.isFinite(val) && val >= 100_000 && val <= 9_000_000_000_000) {
      return { maxPrice: Math.trunc(val), matchedText: mRaw[0] };
    }
  }

  return { maxPrice: null, matchedText: null };
}

function parsePage(text: string): 1 | 2 {
  if (/第\s*[2二]\s*頁|第\s*[2二]\s*页|page\s*2|6\s*[-~～到]\s*10|#6|後\s*5|后\s*5/i.test(text)) {
    return 2;
  }
  return 1;
}

function parseOpAndThreshold(
  textWithoutPrice: string,
  jobId: SpotlightJobId,
  slot: SpotlightSlot,
): { op: SpotlightStatOp; threshold: number } {
  const defaultThr = defaultSpotlightThreshold(jobId, slot);
  const maxThr = maxSpotlightThreshold(jobId, slot);

  // Strip TOP 5 / TOP 10 / 前10 / 第2頁 so those numbers are not mistaken for stat thresholds
  const cleaned = textWithoutPrice
    .replace(/top\s*\d+/gi, " ")
    .replace(/前\s*\d+\s*名?/g, " ")
    .replace(/第\s*[12一二]\s*[頁页]/g, " ")
    .replace(/6\s*[-~～到]\s*10/g, " ");

  let op: SpotlightStatOp = "gte";
  if (/(?:>=|≥|以上|起|至少)/.test(cleaned)) {
    op = "gte";
  } else if (/(?:大於|大于|超過|超过|>(?!=))/.test(cleaned)) {
    op = "gt";
  } else if (/(?:等於|等于|剛好|刚好|=(?!=))/.test(cleaned)) {
    op = "eq";
  } else if (/(?:小於|小于|未滿|未满|<(?!=))/.test(cleaned)) {
    op = "lt";
  }

  // Look for threshold number (1..150), optionally with % or +
  const numRe = /(?:>=|≥|>|<|=|\+)?\s*(\d{1,3})\s*%?/;
  const m = cleaned.match(numRe);
  if (m) {
    const raw = Number(m[1]);
    if (Number.isInteger(raw) && raw >= 1) {
      const clamped = Math.min(maxThr, Math.max(op === "lt" ? 2 : 1, raw));
      return { op, threshold: clamped };
    }
  }

  return { op, threshold: defaultThr };
}

function cleanItemPriceQuery(text: string, matchedPriceText: string | null): string {
  let q = text;
  if (matchedPriceText) {
    q = q.replace(matchedPriceText, " ");
  }
  q = q
    .replace(
      /(?:請|请)?(?:幫我|帮我)?(?:查一下|查詢|查询|搜尋|搜索|找一下|找|查|問|问|看|目前|現在|现在|最便宜的?|最低價的?|最低价的?|價格|价格|行情|多少錢|多少钱|賣多少|卖多少|有沒有|有没有|top\s*\d+|前\s*\d+\s*名?)/gi,
      " ",
    )
    .replace(/[？?！!。，,、]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return q;
}

/**
 * Deterministic, zero-LLM natural language parser for MapleStory market queries in Discord.
 * Routes job-spotlight queries to `spotlight` and item-name queries to `price`.
 */
export function parseDiscordNaturalQuery(rawInput: string): ParsedDiscordQuery {
  const input = rawInput.trim();
  if (!input) {
    return {
      kind: "help",
      reason: "請輸入想查詢的職業裝備或道具名稱，例如：`法師武器 15以上 5億以下` 或 `混沌卷軸 價格`。",
    };
  }

  const { maxPrice, matchedText } = parseMaxPrice(input);
  const jobId = detectJob(input);

  if (jobId) {
    const slot = detectSlot(input);
    const textWithoutPrice = matchedText ? input.replace(matchedText, " ") : input;
    const { op, threshold } = parseOpAndThreshold(textWithoutPrice, jobId, slot);
    const page = parsePage(input);
    const slotLabel = slot === "weapon" ? "武器" : "防具／飾品";
    const pricePart = maxPrice != null ? `・上限 ${maxPrice.toLocaleString("en-US")}` : "";
    return {
      kind: "spotlight",
      jobId,
      slot,
      op,
      threshold,
      maxPrice,
      page,
      summary: `${jobId} ${slotLabel} (${op} ${threshold}${slot === "weapon" ? "" : "%"}${pricePart})`,
    };
  }

  const itemQuery = cleanItemPriceQuery(input, matchedText);
  if (itemQuery.length >= 1) {
    return {
      kind: "price",
      query: itemQuery.slice(0, 60),
      maxPrice,
      summary: `道具查價：${itemQuery.slice(0, 60)}`,
    };
  }

  return {
    kind: "help",
    reason: "無法辨識查詢內容，請試試：`劍士武器 28以上`、`弓箭手防具 15% 3億以下` 或 `道具名稱 價格`。",
  };
}
