import { findCategoryPath } from "./categories.ts";
import type { CategoryNode } from "./types.ts";

export type OptionGroup = "REQUIRE" | "BASIC" | "ENHANCE" | "POTENTIAL";
export type OptionKind = "range" | "choice" | "toggle";
export type OptionUnit = "POINT" | "PERCENT" | "LEVEL" | "COUNT" | "STAGE";

/**
 * Official Rebirth Maple potential `optionType` slot buckets from
 * https://rebirth-maple.com/zh-tw/probability (`optionTemplates-*.js`).
 * - 0: All equipment slots
 * - 10: Weapon only
 * - 11: Non-weapon (Armour / Accessory / Shield)
 * - 20: Top / Bottom / Longcoat
 * - 40: Earring / FaceAccessory / Pendant
 * - 51: Helmet (Cap)
 * - 52: Top / Longcoat (Coat)
 * - 53: Bottom / Longcoat (Pants)
 * - 54: Gloves
 * - 55: Shoes
 */
export type PotentialSlotType = 0 | 10 | 11 | 20 | 40 | 51 | 52 | 53 | 54 | 55;
export type PotentialGrade = 1 | 2 | 3;

export interface OptionCodeDef {
  code: number;
  group: OptionGroup;
  name: string;
  labelZhTw: string;
  kind: OptionKind;
  unit: OptionUnit;
  rate?: boolean;
  wide?: boolean;
  choices?: number[];
  choiceLabelsZhTw?: Record<number, string>;
  potentialSlotType?: PotentialSlotType;
  minPotentialGrade?: PotentialGrade;
  /** Restricts a non-potential option (e.g. 10035 Attack Speed) to weapon slots only. */
  weaponOnly?: boolean;
  /** Restricts basic ATT/M.ATT (10011/10012) to weapons, accessories, and scrolled-ATT armour slots (Gloves/Cape/Shoes/Shield). */
  basicAttSlot?: boolean;
}

export interface SelectedOptionFilter {
  code: number;
  min?: number;
  max?: number;
}

export const MAX_OPTION_FILTERS = 5;
export const POTENTIAL_GRADE_CODE = 20301;
export const ALL_STAT_PERCENT_CODE = 20105;
export const EXPANDED_STAT_PERCENT_CODES = [20101, 20102, 20103, 20104] as const;

const JOB_CHOICES: Record<number, string> = {
  0: "通用",
  1: "劍士",
  2: "法師",
  3: "弓箭手",
  4: "盜賊",
  5: "海盜",
};

const GENDER_CHOICES: Record<number, string> = {
  0: "通用",
  1: "男",
  2: "女",
};

const GRADE_CHOICES: Record<number, string> = {
  0: "無",
  1: "特殊",
  2: "稀有",
  3: "罕見",
};

/** Complete 67 official 5-digit equipment option filter codes from Marketplace-B4yHaBO4.js (mn). */
export const OPTION_CODE_DEFS: readonly OptionCodeDef[] = [
  // REQUIRE (8)
  { code: 11307, group: "REQUIRE", name: "job", labelZhTw: "要求職業", kind: "choice", unit: "POINT", wide: true, choices: [0, 1, 2, 3, 4, 5], choiceLabelsZhTw: JOB_CHOICES },
  { code: 11308, group: "REQUIRE", name: "gender", labelZhTw: "要求性別", kind: "choice", unit: "POINT", wide: true, choices: [0, 1, 2], choiceLabelsZhTw: GENDER_CHOICES },
  { code: 11005, group: "REQUIRE", name: "level", labelZhTw: "要求等級", kind: "range", unit: "LEVEL" },
  { code: 11006, group: "REQUIRE", name: "pop", labelZhTw: "要求名聲", kind: "range", unit: "POINT" },
  { code: 11001, group: "REQUIRE", name: "str", labelZhTw: "要求 STR", kind: "range", unit: "POINT" },
  { code: 11002, group: "REQUIRE", name: "dex", labelZhTw: "要求 DEX", kind: "range", unit: "POINT" },
  { code: 11003, group: "REQUIRE", name: "int", labelZhTw: "要求 INT", kind: "range", unit: "POINT" },
  { code: 11004, group: "REQUIRE", name: "luk", labelZhTw: "要求 LUK", kind: "range", unit: "POINT" },

  // BASIC (16)
  { code: 10001, group: "BASIC", name: "str", labelZhTw: "STR", kind: "range", unit: "POINT" },
  { code: 10002, group: "BASIC", name: "dex", labelZhTw: "DEX", kind: "range", unit: "POINT" },
  { code: 10003, group: "BASIC", name: "int", labelZhTw: "INT", kind: "range", unit: "POINT" },
  { code: 10004, group: "BASIC", name: "luk", labelZhTw: "LUK", kind: "range", unit: "POINT" },
  { code: 10011, group: "BASIC", name: "watt", labelZhTw: "基礎物理攻擊力", kind: "range", unit: "POINT", basicAttSlot: true },
  { code: 10012, group: "BASIC", name: "matt", labelZhTw: "基礎魔法攻擊力", kind: "range", unit: "POINT", basicAttSlot: true },
  { code: 10013, group: "BASIC", name: "def", labelZhTw: "物理防禦力", kind: "range", unit: "POINT" },
  { code: 10014, group: "BASIC", name: "mdef", labelZhTw: "魔法防禦力", kind: "range", unit: "POINT" },
  { code: 10021, group: "BASIC", name: "hp", labelZhTw: "HP", kind: "range", unit: "POINT" },
  { code: 10022, group: "BASIC", name: "mp", labelZhTw: "MP", kind: "range", unit: "POINT" },
  { code: 10031, group: "BASIC", name: "acc", labelZhTw: "命中率", kind: "range", unit: "POINT" },
  { code: 10032, group: "BASIC", name: "eva", labelZhTw: "迴避率", kind: "range", unit: "POINT" },
  { code: 10033, group: "BASIC", name: "speed", labelZhTw: "移動速度", kind: "range", unit: "POINT" },
  { code: 10034, group: "BASIC", name: "jump", labelZhTw: "跳躍力", kind: "range", unit: "POINT" },
  { code: 10035, group: "BASIC", name: "attSpeed", labelZhTw: "武器攻擊速度", kind: "range", unit: "STAGE", weaponOnly: true },
  { code: 10037, group: "BASIC", name: "knockback", labelZhTw: "擊退抗性", kind: "range", unit: "POINT" },

  // ENHANCE (3)
  { code: 12002, group: "ENHANCE", name: "upgrade", labelZhTw: "可升級次數", kind: "range", unit: "COUNT" },
  { code: 12001, group: "ENHANCE", name: "enhance", labelZhTw: "強化次數", kind: "range", unit: "COUNT" },
  { code: 12003, group: "ENHANCE", name: "recovery", labelZhTw: "恢復次數", kind: "range", unit: "COUNT" },

  // POTENTIAL (40) — slot & minimum grade rules verified against rebirth-maple.com/zh-tw/probability
  { code: 20301, group: "POTENTIAL", name: "grade", labelZhTw: "潛能等級", kind: "choice", unit: "POINT", wide: true, choices: [0, 1, 2, 3], choiceLabelsZhTw: GRADE_CHOICES },
  { code: 20105, group: "POTENTIAL", name: "allStat", labelZhTw: "潛能全屬性 %", kind: "range", unit: "PERCENT", rate: true, wide: true, potentialSlotType: 0, minPotentialGrade: 2 },
  { code: 20001, group: "POTENTIAL", name: "str", labelZhTw: "潛能 STR", kind: "range", unit: "POINT", potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20101, group: "POTENTIAL", name: "str", labelZhTw: "潛能 STR %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20002, group: "POTENTIAL", name: "dex", labelZhTw: "潛能 DEX", kind: "range", unit: "POINT", potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20102, group: "POTENTIAL", name: "dex", labelZhTw: "潛能 DEX %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20003, group: "POTENTIAL", name: "int", labelZhTw: "潛能 INT", kind: "range", unit: "POINT", potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20103, group: "POTENTIAL", name: "int", labelZhTw: "潛能 INT %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20004, group: "POTENTIAL", name: "luk", labelZhTw: "潛能 LUK", kind: "range", unit: "POINT", potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20104, group: "POTENTIAL", name: "luk", labelZhTw: "潛能 LUK %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20011, group: "POTENTIAL", name: "watt", labelZhTw: "潛能物理攻擊力", kind: "range", unit: "POINT", potentialSlotType: 10, minPotentialGrade: 1 },
  { code: 20111, group: "POTENTIAL", name: "watt", labelZhTw: "潛能物理攻擊力 %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 10, minPotentialGrade: 1 },
  { code: 20012, group: "POTENTIAL", name: "matt", labelZhTw: "潛能魔法攻擊力", kind: "range", unit: "POINT", potentialSlotType: 10, minPotentialGrade: 1 },
  { code: 20112, group: "POTENTIAL", name: "matt", labelZhTw: "潛能魔法攻擊力 %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 10, minPotentialGrade: 1 },
  { code: 20013, group: "POTENTIAL", name: "def", labelZhTw: "潛能物理防禦力", kind: "range", unit: "POINT", potentialSlotType: 11, minPotentialGrade: 1 },
  { code: 20014, group: "POTENTIAL", name: "mdef", labelZhTw: "潛能魔法防禦力", kind: "range", unit: "POINT", potentialSlotType: 11, minPotentialGrade: 1 },
  { code: 20021, group: "POTENTIAL", name: "hp", labelZhTw: "潛能 HP", kind: "range", unit: "POINT", potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20121, group: "POTENTIAL", name: "hp", labelZhTw: "潛能 HP %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20022, group: "POTENTIAL", name: "mp", labelZhTw: "潛能 MP", kind: "range", unit: "POINT", potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20122, group: "POTENTIAL", name: "mp", labelZhTw: "潛能 MP %", kind: "range", unit: "PERCENT", rate: true, potentialSlotType: 0, minPotentialGrade: 1 },
  { code: 20033, group: "POTENTIAL", name: "speed", labelZhTw: "潛能移動速度", kind: "range", unit: "POINT", potentialSlotType: 55, minPotentialGrade: 1 },
  { code: 20034, group: "POTENTIAL", name: "jump", labelZhTw: "潛能跳躍力", kind: "range", unit: "POINT", potentialSlotType: 55, minPotentialGrade: 1 },
  { code: 20035, group: "POTENTIAL", name: "attSpeed", labelZhTw: "潛能攻擊速度", kind: "range", unit: "STAGE", potentialSlotType: 10, minPotentialGrade: 3 },
  { code: 20136, group: "POTENTIAL", name: "crit", labelZhTw: "爆擊機率 %", kind: "range", unit: "PERCENT", potentialSlotType: 10, minPotentialGrade: 1 },
  { code: 20141, group: "POTENTIAL", name: "ignoreDef", labelZhTw: "無視防禦率 %", kind: "range", unit: "PERCENT", potentialSlotType: 10, minPotentialGrade: 1 },
  { code: 20144, group: "POTENTIAL", name: "recoveryUp", labelZhTw: "恢復效率 %", kind: "range", unit: "PERCENT", potentialSlotType: 11, minPotentialGrade: 3 },
  { code: 20145, group: "POTENTIAL", name: "itemDrop", labelZhTw: "道具掉落率 %", kind: "range", unit: "PERCENT", potentialSlotType: 40, minPotentialGrade: 3 },
  { code: 20146, group: "POTENTIAL", name: "mesoDrop", labelZhTw: "楓幣掉落率 %", kind: "range", unit: "PERCENT", potentialSlotType: 40, minPotentialGrade: 3 },
  { code: 20147, group: "POTENTIAL", name: "hpSteal", labelZhTw: "HP 吸收 %", kind: "range", unit: "PERCENT", potentialSlotType: 10, minPotentialGrade: 3 },
  { code: 20148, group: "POTENTIAL", name: "mpSteal", labelZhTw: "MP 吸收 %", kind: "range", unit: "PERCENT", potentialSlotType: 10, minPotentialGrade: 3 },
  { code: 20149, group: "POTENTIAL", name: "bossDamage", labelZhTw: "BOSS 傷害 %", kind: "range", unit: "PERCENT", potentialSlotType: 10, minPotentialGrade: 3 },
  { code: 20161, group: "POTENTIAL", name: "resFire", labelZhTw: "火屬性抗性 %", kind: "range", unit: "PERCENT", potentialSlotType: 11, minPotentialGrade: 3 },
  { code: 20162, group: "POTENTIAL", name: "resCold", labelZhTw: "冰屬性抗性 %", kind: "range", unit: "PERCENT", potentialSlotType: 11, minPotentialGrade: 3 },
  { code: 20163, group: "POTENTIAL", name: "resLightning", labelZhTw: "雷屬性抗性 %", kind: "range", unit: "PERCENT", potentialSlotType: 11, minPotentialGrade: 3 },
  { code: 20164, group: "POTENTIAL", name: "resPoison", labelZhTw: "毒屬性抗性 %", kind: "range", unit: "PERCENT", potentialSlotType: 11, minPotentialGrade: 3 },
  { code: 20165, group: "POTENTIAL", name: "resHoly", labelZhTw: "神聖屬性抗性 %", kind: "range", unit: "PERCENT", potentialSlotType: 11, minPotentialGrade: 3 },
  { code: 20142, group: "POTENTIAL", name: "pkStatus", labelZhTw: "PK 異常狀態持續減少 %", kind: "range", unit: "PERCENT", potentialSlotType: 52, minPotentialGrade: 2 },
  { code: 20143, group: "POTENTIAL", name: "pkKnockback", labelZhTw: "PK 擊退抵抗 %", kind: "range", unit: "PERCENT", potentialSlotType: 55, minPotentialGrade: 3 },
  { code: 20201, group: "POTENTIAL", name: "pkFreeze", labelZhTw: "PK 冰凍免疫", kind: "toggle", unit: "POINT", potentialSlotType: 51, minPotentialGrade: 3 },
  { code: 20202, group: "POTENTIAL", name: "pkCritWound", labelZhTw: "PK 致命傷", kind: "toggle", unit: "POINT", potentialSlotType: 10, minPotentialGrade: 3 },
] as const;

export const OPTION_DEF_MAP = new Map<number, OptionCodeDef>(
  OPTION_CODE_DEFS.map((def) => [def.code, def]),
);

const SLOT_WEAPON: ReadonlySet<PotentialSlotType> = new Set([0, 10]);
const SLOT_ARMOUR_ALL: ReadonlySet<PotentialSlotType> = new Set([0, 11, 20, 51, 52, 53, 54, 55]);
const SLOT_ACCESSORY_ALL: ReadonlySet<PotentialSlotType> = new Set([0, 11, 40]);
const SLOT_HELMET: ReadonlySet<PotentialSlotType> = new Set([0, 11, 51]);
const SLOT_TOP: ReadonlySet<PotentialSlotType> = new Set([0, 11, 20, 52]);
const SLOT_BOTTOM: ReadonlySet<PotentialSlotType> = new Set([0, 11, 20, 53]);
const SLOT_LONGCOAT: ReadonlySet<PotentialSlotType> = new Set([0, 11, 20, 52, 53]);
const SLOT_GLOVES: ReadonlySet<PotentialSlotType> = new Set([0, 11, 54]);
const SLOT_SHOES: ReadonlySet<PotentialSlotType> = new Set([0, 11, 55]);
const SLOT_NON_WEAPON_GENERIC: ReadonlySet<PotentialSlotType> = new Set([0, 11]);

/**
 * Returns the set of official potential `optionType` buckets allowed for the selected
 * equipment category, or `null` when no slot restriction applies (all potentials allowed).
 */
export function resolveAllowedPotentialSlotTypes(
  selectedCategory: string | null,
  categoryTree: CategoryNode[],
): ReadonlySet<PotentialSlotType> | null {
  if (!selectedCategory || selectedCategory === "EQUIPMENT") return null;
  const path = findCategoryPath(categoryTree, selectedCategory);
  if (!path || path.length === 0) return null;
  if (path[0]?.value !== "EQUIPMENT") return null;

  const second = path[1]?.value;
  const leaf = path[path.length - 1]?.value;

  if (second === "WEAPON") return SLOT_WEAPON;
  if (leaf === "ARMOUR") return SLOT_ARMOUR_ALL;
  if (leaf === "ACCESSORY") return SLOT_ACCESSORY_ALL;

  switch (leaf) {
    case "Helmet":
    case "Cap":
      return SLOT_HELMET;
    case "Top":
    case "Coat":
      return SLOT_TOP;
    case "Bottom":
    case "Pants":
      return SLOT_BOTTOM;
    case "Longcoat":
      return SLOT_LONGCOAT;
    case "Gloves":
    case "Glove":
      return SLOT_GLOVES;
    case "Shoes":
      return SLOT_SHOES;
    case "Earring":
    case "Earrings":
    case "FaceAccessory":
    case "Pendant":
      return SLOT_ACCESSORY_ALL;
    default:
      return SLOT_NON_WEAPON_GENERIC;
  }
}

export function getSelectedPotentialGrade(filters: readonly SelectedOptionFilter[]): number | null {
  const found = filters.find((f) => f.code === POTENTIAL_GRADE_CODE);
  return found?.min ?? null;
}

const BASIC_ATT_ARMOUR_LEAVES = new Set(["Gloves", "Glove", "Cape", "Shoes", "Shield"]);

export function isOptionAvailableForContext(
  code: number,
  selectedCategory: string | null,
  categoryTree: CategoryNode[],
  selectedPotentialGrade?: number | null,
): boolean {
  const def = OPTION_DEF_MAP.get(code);
  if (!def) return false;

  if (def.weaponOnly || def.basicAttSlot) {
    if (selectedCategory && selectedCategory !== "EQUIPMENT") {
      const path = findCategoryPath(categoryTree, selectedCategory);
      if (path && path.length > 0 && path[0]?.value === "EQUIPMENT") {
        const second = path[1]?.value;
        const leaf = path[path.length - 1]?.value ?? "";
        if (def.weaponOnly && second !== "WEAPON") {
          return false;
        }
        if (def.basicAttSlot) {
          const allowed =
            second === "WEAPON" ||
            second === "ACCESSORY" ||
            BASIC_ATT_ARMOUR_LEAVES.has(leaf);
          if (!allowed) return false;
        }
      }
    }
  }

  if (def.group !== "POTENTIAL" || def.code === POTENTIAL_GRADE_CODE) return true;

  if (selectedPotentialGrade === 0) return false;
  if (
    selectedPotentialGrade != null &&
    def.minPotentialGrade != null &&
    def.minPotentialGrade > selectedPotentialGrade
  ) {
    return false;
  }

  const allowedSlots = resolveAllowedPotentialSlotTypes(selectedCategory, categoryTree);
  if (allowedSlots !== null && def.potentialSlotType != null && !allowedSlots.has(def.potentialSlotType)) {
    return false;
  }
  return true;
}

export function pruneUnavailableOptionFilters(
  filters: SelectedOptionFilter[],
  selectedCategory: string | null,
  categoryTree: CategoryNode[],
): SelectedOptionFilter[] {
  if (filters.length === 0) return filters;
  const grade = getSelectedPotentialGrade(filters);
  const next = filters.filter((f) =>
    isOptionAvailableForContext(f.code, selectedCategory, categoryTree, grade),
  );
  return next.length === filters.length ? filters : next;
}

export function getOptionMaxBound(def: OptionCodeDef): number {
  if (def.code === 20143) return 120;
  switch (def.unit) {
    case "PERCENT":
      return 100;
    case "LEVEL":
      return 300;
    case "COUNT":
      return 99;
    case "STAGE":
      return 20;
    default:
      return 999;
  }
}

export function hasAllStatConflict(code: number, existingCodes: number[]): boolean {
  const existing = new Set(existingCodes);
  if (code === ALL_STAT_PERCENT_CODE) {
    return EXPANDED_STAT_PERCENT_CODES.some((c) => existing.has(c));
  }
  if ((EXPANDED_STAT_PERCENT_CODES as readonly number[]).includes(code)) {
    return existing.has(ALL_STAT_PERCENT_CODE);
  }
  return false;
}

export function isValidOptionFilter(filter: SelectedOptionFilter): boolean {
  const def = OPTION_DEF_MAP.get(filter.code);
  if (!def) return false;
  if (filter.min == null && filter.max == null) return false;
  const maxBound = getOptionMaxBound(def);
  for (const val of [filter.min, filter.max]) {
    if (val != null && (!Number.isInteger(val) || val < 0 || val > maxBound)) {
      return false;
    }
  }
  if (filter.min != null && filter.max != null && filter.min > filter.max) {
    return false;
  }
  if (def.kind === "choice") {
    return filter.min === filter.max && (def.choices ?? []).includes(filter.min!);
  }
  if (def.kind === "toggle") {
    return filter.min === 1 && filter.max === 1;
  }
  return true;
}

export function formatOptionTriplet(filter: SelectedOptionFilter): string {
  return `${filter.code}:${filter.min ?? ""}:${filter.max ?? ""}`;
}

/** Serialize selected filters for URL `?opt=` without expanding 20105 into 4 individual stat codes. */
export function serializeOptionUrlQuery(filters: SelectedOptionFilter[]): string | undefined {
  const valid = filters.filter(isValidOptionFilter).slice(0, MAX_OPTION_FILTERS);
  if (valid.length === 0) return undefined;
  return valid
    .toSorted((a, b) => a.code - b.code)
    .map(formatOptionTriplet)
    .join(",");
}

export function serializeOptionQuery(filters: SelectedOptionFilter[]): string | undefined {
  const valid = filters.filter(isValidOptionFilter).slice(0, MAX_OPTION_FILTERS);
  if (valid.length === 0) return undefined;
  const expanded = valid.flatMap((f) =>
    f.code === ALL_STAT_PERCENT_CODE
      ? EXPANDED_STAT_PERCENT_CODES.map((code) => ({ ...f, code }))
      : [f],
  );
  return expanded
    .toSorted((a, b) => a.code - b.code)
    .map(formatOptionTriplet)
    .join(",");
}

export function parseOptionQuery(raw: string | null | undefined): SelectedOptionFilter[] {
  if (!raw) return [];
  const result: SelectedOptionFilter[] = [];
  for (const part of raw.split(",")) {
    const match = /^(\d{5}):(\d{0,4}):(\d{0,4})$/.exec(part.trim());
    if (!match) continue;
    const item: SelectedOptionFilter = {
      code: Number(match[1]),
      min: match[2] === "" ? undefined : Number(match[2]),
      max: match[3] === "" ? undefined : Number(match[3]),
    };
    const existingCodes = result.map((r) => r.code);
    if (
      isValidOptionFilter(item) &&
      !existingCodes.includes(item.code) &&
      !hasAllStatConflict(item.code, existingCodes)
    ) {
      result.push(item);
      if (result.length >= MAX_OPTION_FILTERS) break;
    }
  }
  return result.sort((a, b) => a.code - b.code);
}
