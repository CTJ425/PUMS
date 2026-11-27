import type { ExtraRecord } from "./types.ts";

export const EXTRA_KEY = {
  STR: "b1",
  DEX: "b2",
  INT: "b3",
  LUK: "b4",
  POP: "b5",
  ATT: "c1",
  MAGIC_ATT: "c2",
  DEF: "c3",
  MAGIC_DEF: "c4",
  MAGIC_DEF_ALT: "c5",
  ACC: "c6",
  EVA: "c7",
  HP: "c8",
  MP: "c9",
  SPEED: "c10",
  JUMP: "c11",
  ATT_SPEED: "c12",
  KNOCKBACK: "c13",
  KNOCKBACK_ALT: "c14",
  CRIT_RATE: "c15",
  ATT_SPEED_STAGE: "c16",
  RES_COLD: "r1",
  RES_FIRE: "r2",
  RES_LIGHTNING: "r3",
  RES_POISON: "r4",
  RES_HOLY: "r5",
  ENHANCE: "e1",
  ENHANCE_TRIES: "e2",
  UPGRADE: "e3",
  CHARGE: "e4",
  REFINED: "e5",
  POTENTIAL_GRADE: "g1",
  POTENTIALS: "g2",
  MAKER_GEMS: "m1",
  MAKER_APPLIED: "m2",
} as const;

export const EXTRA_STAT_LABELS_ZHTW: Record<string, string> = {
  b1: "STR",
  b2: "DEX",
  b3: "INT",
  b4: "LUK",
  b5: "名聲",
  c1: "物攻",
  c2: "魔攻",
  c3: "物防",
  c4: "魔防",
  c5: "魔防",
  c6: "命中",
  c7: "迴避",
  c8: "HP",
  c9: "MP",
  c10: "移速",
  c11: "跳躍",
  c12: "攻速",
  c13: "抗擊退",
  c14: "抗擊退",
  c15: "爆擊%",
  c16: "攻速階段",
  r1: "冰抗%",
  r2: "火抗%",
  r3: "雷抗%",
  r4: "毒抗%",
  r5: "聖抗%",
  e1: "強化",
  e2: "衝卷次數",
  e3: "可升級次數",
  e4: "充能",
  e5: "精煉",
  m2: "鍛造套用",
};

export const POTENTIAL_GRADE_LABELS_ZHTW: Record<number, string> = {
  0: "無",
  1: "特殊",
  2: "稀有",
  3: "罕見",
};

/** Keys excluded when querying /marketplace/items/itemOption (upstream dn set). */
export const ITEM_OPTION_EXCLUDED_EXTRA_KEYS = new Set<string>([
  EXTRA_KEY.POTENTIALS,
  EXTRA_KEY.MAKER_GEMS,
]);

function normalizeExtraKeyAlias(key: string): string {
  const lower = key.toLowerCase();
  if (lower === EXTRA_KEY.MAGIC_DEF_ALT) return EXTRA_KEY.MAGIC_DEF;
  if (lower === EXTRA_KEY.KNOCKBACK_ALT) return EXTRA_KEY.KNOCKBACK;
  return lower;
}

function escapeJsonString(val: unknown): string {
  return String(val ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

/** Canonical serializer matching upstream yt()/cn() for g2 and m1 fields. */
export function canonicalizeJsonValue(val: unknown): string {
  if (Array.isArray(val)) {
    return "[" + val.map(canonicalizeJsonValue).join(",") + "]";
  }
  if (val != null && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    return (
      "{" +
      Object.keys(obj)
        .sort()
        .map((k) => `"${escapeJsonString(k)}":${canonicalizeJsonValue(obj[k])}`)
        .join(",") +
      "}"
    );
  }
  return `"${escapeJsonString(val)}"`;
}

export function canonicalizeComplexExtra(raw: unknown): string {
  if (raw == null) return "";
  let parsed: unknown = raw;
  if (typeof parsed === "string") {
    const stripped = parsed.startsWith("__json__:") ? parsed.slice(9) : parsed;
    try {
      parsed = JSON.parse(stripped);
    } catch {
      return stripped.trim();
    }
  }
  if (parsed == null) return "";
  if (typeof parsed !== "object") return String(parsed).trim();

  const entries = Array.isArray(parsed)
    ? parsed
    : Object.keys(parsed as Record<string, unknown>)
        .sort((a, b) => {
          const na = Number(a);
          const nb = Number(b);
          const fa = Number.isFinite(na);
          const fb = Number.isFinite(nb);
          if (fa && fb) return na - nb;
          if (fa) return -1;
          if (fb) return 1;
          return a < b ? -1 : a > b ? 1 : 0;
        })
        .map((k) => (parsed as Record<string, unknown>)[k]);

  return "[" + entries.map(canonicalizeJsonValue).sort().join(",") + "]";
}

/** Normalize raw itemOption/extra object matching upstream Xt(). */
export function normalizeExtra(raw: ExtraRecord | null | undefined): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!raw || typeof raw !== "object") return {};
  for (const [k, v] of Object.entries(raw)) {
    if (v == null) continue;
    const lower = normalizeExtraKeyAlias(k);
    if (!/^[a-z0-9_]{1,8}$/i.test(lower)) continue;
    if (lower === EXTRA_KEY.ENHANCE && (v === "0" || v === 0 || v === "")) {
      continue;
    }
    if (ITEM_OPTION_EXCLUDED_EXTRA_KEYS.has(lower)) {
      const canonical = canonicalizeComplexExtra(v);
      if (canonical) result[lower] = canonical;
    } else {
      result[lower] = String(v);
    }
  }
  return { ...result };
}

/** Build query params for /marketplace/items/itemOption (excludes g2 and m1). */
export function buildItemOptionExtraParams(
  normalizedExtra: Record<string, string>,
): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(normalizedExtra)) {
    if (!ITEM_OPTION_EXCLUDED_EXTRA_KEYS.has(k.toLowerCase())) {
      params[`extra[${k}]`] = v;
    }
  }
  return params;
}

/** Build query params for /marketplace/items/stats/timeseries (includes canonical g2/m1). */
export function buildTimeseriesExtraParams(
  normalizedExtra: Record<string, string>,
): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(normalizedExtra)) {
    params[`extra[${k}]`] = v;
  }
  return params;
}

export interface DecodedPotentials {
  grade: number | null;
  gradeLabel: string | null;
  lines: string[];
}

export interface PotentialSlot {
  text?: string;
  go?: Record<string, number>;
  gr?: Record<string, number>;
  ge?: Record<string, number>;
}

export interface ParsedPotentials {
  grade: number | null;
  slots: PotentialSlot[];
}

export function parsePotentialSlots(raw: ExtraRecord | null | undefined): ParsedPotentials {
  if (!raw) return { grade: null, slots: [] };
  const lowered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    lowered[k.toLowerCase()] = v;
  }

  const gradeRaw = lowered[EXTRA_KEY.POTENTIAL_GRADE];
  const gradeNum = gradeRaw == null || gradeRaw === "" ? null : Number(gradeRaw);
  const grade = gradeNum != null && Number.isFinite(gradeNum) && gradeNum > 0 ? gradeNum : null;

  let g2 = lowered[EXTRA_KEY.POTENTIALS];
  if (typeof g2 === "string") {
    const stripped = g2.startsWith("__json__:") ? g2.slice(9) : g2;
    try {
      g2 = JSON.parse(stripped);
    } catch {
      g2 = null;
    }
  }

  const slots: PotentialSlot[] = [];
  if (g2 && typeof g2 === "object") {
    const ordered = Array.isArray(g2)
      ? (g2 as PotentialSlot[])
      : Object.keys(g2 as Record<string, PotentialSlot>)
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => (g2 as Record<string, PotentialSlot>)[k]);

    for (const slot of ordered) {
      if (slot && typeof slot === "object") slots.push(slot);
    }
  }

  return { grade, slots };
}

const HANGUL_RE = /[가-힣]/;

const KOREAN_POTENTIAL_RULES: Array<[RegExp, string]> = [
  [/보스\s*몬스터\s*공격\s*시\s*데미지/g, "BOSS傷"],
  [/보스\s*데미지/g, "BOSS傷"],
  [/몬스터\s*방어[력율]\s*(\d+%?)\s*무시/g, "無視防禦 $1"],
  [/공격\s*시\s*치명적\s*상처\s*\+?(\d+%?)/g, "攻擊時致命傷 +$1"],
  [/피해의\s*(\d+%?)\s*(HP|MP)\s*흡수/gi, "傷害 $1 $2 吸收"],
  [/아이템\s*드롭률/g, "掉寶率"],
  [/메소\s*획득량/g, "楓幣獲得"],
  [/스킬\s*재사용\s*대기시간/g, "冷卻時間"],
  [/모든\s*스킬\s*레벨/g, "全技能等級"],
  [/크리티컬\s*확률/g, "爆擊率"],
  [/크리티컬\s*데미지/g, "爆擊傷害"],
  [/올스탯/g, "全屬性"],
  [/공격력/g, "物攻"],
  [/마력/g, "魔攻"],
  [/물리방어력/g, "物防"],
  [/마법방어력/g, "魔防"],
  [/이동속도/g, "移速"],
  [/점프력/g, "跳躍"],
  [/명중률/g, "命中"],
  [/회피율/g, "迴避"],
  [/공격속도/g, "攻速"],
  [/최대\s*HP/gi, "MaxHP"],
  [/최대\s*MP/gi, "MaxMP"],
  [/데미지/g, "總傷害"],
  [/힘/g, "STR"],
  [/민첩/g, "DEX"],
  [/지력/g, "INT"],
  [/행운/g, "LUK"],
];

/** Translate upstream Korean potential/stat phrases into zh-TW / English labels. */
export function translatePotentialText(rawText: string): string {
  let out = rawText.trim();
  for (const [pattern, replacement] of KOREAN_POTENTIAL_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s*:\s*/g, " ").replace(/\s+/g, " ").trim();
}

function formatPotentialSlotBuckets(slot: PotentialSlot): string[] {
  const parts: string[] = [];
  const buckets: Array<{ data?: Record<string, number>; suffix: string }> = [
    { data: slot.go, suffix: "" },
    { data: slot.gr, suffix: "%" },
    { data: slot.ge, suffix: "" },
  ];
  for (const { data, suffix } of buckets) {
    if (!data || typeof data !== "object") continue;
    for (const [statKey, val] of Object.entries(data)) {
      const norm = normalizeExtraKeyAlias(statKey);
      const label = EXTRA_STAT_LABELS_ZHTW[norm] ?? norm;
      parts.push(`${label} +${val}${suffix}`);
    }
  }
  return parts;
}

export function decodePotentials(raw: ExtraRecord | null | undefined): DecodedPotentials | null {
  const { grade, slots } = parsePotentialSlots(raw);
  const lines: string[] = [];

  for (const slot of slots) {
    const parts = formatPotentialSlotBuckets(slot);
    if (typeof slot.text === "string" && slot.text.trim()) {
      const translated = translatePotentialText(slot.text);
      if (!HANGUL_RE.test(translated) || parts.length === 0) {
        lines.push(translated);
        continue;
      }
    }
    if (parts.length > 0) lines.push(parts.join(" "));
  }

  if (grade == null && lines.length === 0) return null;
  return {
    grade,
    gradeLabel: grade != null ? (POTENTIAL_GRADE_LABELS_ZHTW[grade] ?? `#${grade}`) : null,
    lines,
  };
}

const CAPABILITY_PRIORITY: readonly string[] = [
  "c1",
  "c2",
  "b1",
  "b2",
  "b3",
  "b4",
  "c15",
  "c8",
  "c9",
  "c10",
  "c11",
  "c6",
  "c7",
  "c3",
  "c4",
  "c12",
  "b5",
  "r1",
  "r2",
  "r3",
  "r4",
  "r5",
];

const CAPABILITY_PRIORITY_MAP = new Map<string, number>(
  CAPABILITY_PRIORITY.map((k, idx) => [k, idx]),
);

export interface EquipmentMetadata {
  stats: string[];
  upgradeRemaining: number | null;
  scrollApplied: number | null;
  scrollAttempts: number | null;
  isCrafted: boolean;
  makerGemCodes: string[];
  refined: number | null;
}

function parsePositiveInt(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function parseNonNegInt(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

function parseMakerGems(raw: unknown): string[] {
  if (raw == null) return [];
  let parsed: unknown = raw;
  if (typeof parsed === "string") {
    const stripped = parsed.startsWith("__json__:") ? parsed.slice(9) : parsed;
    try {
      parsed = JSON.parse(stripped);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== "object") return [];
  const entries = Array.isArray(parsed)
    ? parsed
    : Object.keys(parsed as Record<string, unknown>)
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => (parsed as Record<string, unknown>)[k]);
  return entries.map((v) => String(v ?? "").trim()).filter(Boolean);
}

/**
 * Decodes non-zero equipment stats (sorted by combat priority) alongside
 * scroll slots remaining (e3), enhancement count (e1/e2), and maker crafting state (m1/m2/e5).
 */
export function parseEquipmentMetadata(raw: ExtraRecord | null | undefined): EquipmentMetadata {
  if (!raw) {
    return {
      stats: [],
      upgradeRemaining: null,
      scrollApplied: null,
      scrollAttempts: null,
      isCrafted: false,
      makerGemCodes: [],
      refined: null,
    };
  }

  const lowered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    lowered[normalizeExtraKeyAlias(k)] = v;
  }

  const upgradeRemaining = parseNonNegInt(lowered[EXTRA_KEY.UPGRADE]);
  const scrollApplied = parsePositiveInt(lowered[EXTRA_KEY.ENHANCE]);
  const scrollAttempts = parsePositiveInt(lowered[EXTRA_KEY.ENHANCE_TRIES]);
  const refined = parsePositiveInt(lowered[EXTRA_KEY.REFINED]);
  const makerGemCodes = parseMakerGems(lowered[EXTRA_KEY.MAKER_GEMS]);
  const makerApplied = parsePositiveInt(lowered[EXTRA_KEY.MAKER_APPLIED]) != null;
  const isCrafted = makerApplied || makerGemCodes.length > 0 || refined != null;

  const statSkip = new Set<string>([
    EXTRA_KEY.POTENTIAL_GRADE,
    EXTRA_KEY.POTENTIALS,
    EXTRA_KEY.MAKER_GEMS,
    EXTRA_KEY.MAKER_APPLIED,
    EXTRA_KEY.ENHANCE,
    EXTRA_KEY.ENHANCE_TRIES,
    EXTRA_KEY.UPGRADE,
    EXTRA_KEY.CHARGE,
    EXTRA_KEY.REFINED,
    EXTRA_KEY.ATT_SPEED_STAGE,
  ]);

  const statEntries: Array<{ key: string; label: string; value: number }> = [];
  for (const [alias, v] of Object.entries(lowered)) {
    if (statSkip.has(alias) || v == null || v === "") continue;
    const num = Number(v);
    if (Number.isFinite(num) && num === 0) continue;
    const label = EXTRA_STAT_LABELS_ZHTW[alias] ?? alias.toUpperCase();
    statEntries.push({
      key: alias,
      label,
      value: Number.isFinite(num) ? num : 0,
    });
  }

  statEntries.sort((a, b) => {
    const pa = CAPABILITY_PRIORITY_MAP.get(a.key) ?? 999;
    const pb = CAPABILITY_PRIORITY_MAP.get(b.key) ?? 999;
    return pa - pb || a.key.localeCompare(b.key);
  });

  const stats = statEntries.map((entry) => {
    const rawVal = lowered[entry.key];
    const num = Number(rawVal);
    if (Number.isFinite(num) && num > 0 && entry.key !== EXTRA_KEY.ATT_SPEED) {
      return `${entry.label} +${rawVal}`;
    }
    return `${entry.label} ${rawVal}`;
  });

  return {
    stats,
    upgradeRemaining,
    scrollApplied,
    scrollAttempts,
    isCrafted,
    makerGemCodes,
    refined,
  };
}

export function decodeStatChips(raw: ExtraRecord | null | undefined): string[] {
  if (!raw) return [];
  const norm = normalizeExtra(raw);
  const chips: string[] = [];
  const skip = new Set<string>([
    EXTRA_KEY.POTENTIAL_GRADE,
    EXTRA_KEY.POTENTIALS,
    EXTRA_KEY.MAKER_GEMS,
    EXTRA_KEY.MAKER_APPLIED,
    EXTRA_KEY.ATT_SPEED,
    EXTRA_KEY.ATT_SPEED_STAGE,
  ]);
  for (const [k, v] of Object.entries(norm)) {
    const alias = normalizeExtraKeyAlias(k);
    if (skip.has(alias)) continue;
    const label = EXTRA_STAT_LABELS_ZHTW[alias] ?? alias.toUpperCase();
    chips.push(`${label} ${v}`);
  }
  return chips;
}

/**
 * Mandatory post-filter for /marketplace/items/itemOption responses:
 * upstream ignores g2/m1 query params, so client & Cron must verify exact match.
 */
export function matchesTargetExtra(
  listingExtra: ExtraRecord | null | undefined,
  targetNormalized: Record<string, string>,
): boolean {
  const keys = Object.keys(targetNormalized);
  if (keys.length === 0) return true;
  const candidate = normalizeExtra(listingExtra);
  for (const k of keys) {
    if (!Object.hasOwn(candidate, k) || candidate[k] !== targetNormalized[k]) {
      return false;
    }
  }
  // Ensure no extra unrequested keys diverge when comparing exact option variants
  for (const k of Object.keys(candidate)) {
    if (!Object.hasOwn(targetNormalized, k) || candidate[k] !== targetNormalized[k]) {
      return false;
    }
  }
  return true;
}
