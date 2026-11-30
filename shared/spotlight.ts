import {
  POTENTIAL_GRADE_LABELS_ZHTW,
  decodePotentials,
  parsePotentialSlots,
} from "./extraKeys.ts";
import type { ExtraRecord } from "./types.ts";

export type SpotlightJobId = "warrior" | "archer" | "thief" | "magician" | "pirate";
export type SpotlightSlot = "weapon" | "armour_accessory";
export type MainStatKey = "b1" | "b2" | "b3" | "b4";
export type MainStatLabel = "STR" | "DEX" | "INT" | "LUK";

export interface JobStatSpec {
  statKey: MainStatKey;
  statLabel: MainStatLabel;
  optionCode: string;
}

export interface SpotlightJobConfig {
  id: SpotlightJobId;
  labelZh: string;
  upstreamJob: string;
  stats: JobStatSpec[];
  weaponRuleLabel: string;
  armourRuleLabel: string;
}

export const SPOTLIGHT_JOBS: Record<SpotlightJobId, SpotlightJobConfig> = {
  warrior: {
    id: "warrior",
    labelZh: "劍士",
    upstreamJob: "Warrior",
    stats: [{ statKey: "b1", statLabel: "STR", optionCode: "20101" }],
    weaponRuleLabel: "稀有 / 罕見・潛能物攻 ≥ 28",
    armourRuleLabel: "STR % ≥ 15%",
  },
  archer: {
    id: "archer",
    labelZh: "弓箭手",
    upstreamJob: "Archer",
    stats: [{ statKey: "b2", statLabel: "DEX", optionCode: "20102" }],
    weaponRuleLabel: "稀有 / 罕見・潛能物攻 ≥ 28",
    armourRuleLabel: "DEX % ≥ 15%",
  },
  thief: {
    id: "thief",
    labelZh: "盜賊",
    upstreamJob: "Thief",
    stats: [{ statKey: "b4", statLabel: "LUK", optionCode: "20104" }],
    weaponRuleLabel: "稀有 / 罕見・潛能物攻 ≥ 28",
    armourRuleLabel: "LUK % ≥ 15%",
  },
  magician: {
    id: "magician",
    labelZh: "法師",
    upstreamJob: "Magician",
    stats: [{ statKey: "b3", statLabel: "INT", optionCode: "20103" }],
    weaponRuleLabel: "稀有 / 罕見・潛能魔攻 % ≥ 10%",
    armourRuleLabel: "INT % ≥ 15%",
  },
  pirate: {
    id: "pirate",
    labelZh: "海盜",
    upstreamJob: "Pirate",
    stats: [
      { statKey: "b1", statLabel: "STR", optionCode: "20101" },
      { statKey: "b2", statLabel: "DEX", optionCode: "20102" },
    ],
    weaponRuleLabel: "稀有 / 罕見・潛能物攻 ≥ 28",
    armourRuleLabel: "STR 或 DEX % ≥ 15%",
  },
};

export const SPOTLIGHT_JOB_ORDER: SpotlightJobId[] = [
  "warrior",
  "archer",
  "thief",
  "magician",
  "pirate",
];

export const WEAPON_PHYS_ATT_MIN = 28;
export const MAGE_WEAPON_MAGIC_PCT_MIN = 10;
export const ARMOUR_MAIN_STAT_PCT_MIN = 15;
export const ALLOWED_WEAPON_POTENTIAL_GRADES = new Set([2, 3]); // 2=稀有, 3=罕見

export type SpotlightStatOp = "gte" | "gt" | "eq" | "lt";

export const SPOTLIGHT_STAT_OP_ORDER: SpotlightStatOp[] = ["gte", "gt", "eq", "lt"];

export const SPOTLIGHT_STAT_OP_SYMBOLS: Record<SpotlightStatOp, string> = {
  gte: "≥",
  gt: ">",
  eq: "=",
  lt: "<",
};

export interface SpotlightEvaluation {
  matched: boolean;
  grade: number | null;
  gradeLabel: string | null;
  potentials: string[];
  metricLabel: string;
  metricValue: string;
  numericMetric: number;
  matchedStat: MainStatLabel | null;
  matchedStats: MainStatLabel[];
  ruleSummary: string;
}

export interface SpotlightVariant {
  variantId: string;
  itemCode: string;
  mainType: string;
  subType: string | null;
  nameKo: string;
  jobs: string[];
  minPrice: number;
  maxPrice: number;
  onSaleCount: number;
  hasMoreListings: boolean;
  extra: ExtraRecord | null;
  grade: number | null;
  gradeLabel: string | null;
  potentials: string[];
  metricLabel: string;
  metricValue: string;
  numericMetric: number;
  matchedStat: MainStatLabel | null;
  matchedStats: MainStatLabel[];
  ruleSummary: string;
}

export interface SpotlightResponse {
  job: SpotlightJobId;
  slot: SpotlightSlot;
  statOp: SpotlightStatOp;
  statPct: number;
  fetchedAt: string;
  totalMatches: number;
  truncated: boolean;
  stale?: boolean;
  candidatesScanned: number;
  variants: SpotlightVariant[];
}

export function isSpotlightJobId(value: string | null): value is SpotlightJobId {
  return value != null && Object.prototype.hasOwnProperty.call(SPOTLIGHT_JOBS, value);
}

export function isSpotlightSlot(value: string | null): value is SpotlightSlot {
  return value === "weapon" || value === "armour_accessory";
}

export function isSpotlightStatOp(value: string | null): value is SpotlightStatOp {
  return value === "gte" || value === "gt" || value === "eq" || value === "lt";
}

export function defaultSpotlightThreshold(job: SpotlightJobId, slot: SpotlightSlot): number {
  if (slot === "weapon") {
    return job === "magician" ? MAGE_WEAPON_MAGIC_PCT_MIN : WEAPON_PHYS_ATT_MIN;
  }
  return ARMOUR_MAIN_STAT_PCT_MIN;
}

export function maxSpotlightThreshold(job: SpotlightJobId, slot: SpotlightSlot): number {
  if (slot === "weapon" && job !== "magician") return 150;
  return 45;
}

export function clampSpotlightThreshold(
  raw: unknown,
  job: SpotlightJobId,
  slot: SpotlightSlot,
): number {
  const fallback = defaultSpotlightThreshold(job, slot);
  const maxVal = maxSpotlightThreshold(job, slot);
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(maxVal, Math.trunc(n)));
}

export function clampStatPct(raw: unknown, fallback = ARMOUR_MAIN_STAT_PCT_MIN): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(45, Math.trunc(n)));
}

export function buildSpotlightScopeKey(
  job: SpotlightJobId,
  slot: SpotlightSlot,
  statOp: SpotlightStatOp,
  statPct: number,
): string {
  return `${job}:${slot}:${statOp}:${statPct}`;
}

/**
 * Filter a cached broader `gte` superset (for BOTH `armour_accessory` and `weapon`) in memory
 * for any stricter user query (`gte >= base`, `gt + 1 >= base`, `eq >= base`) with 0 upstream calls.
 */
export interface SpotlightGroupedQuerySpec {
  itemCategory: string;
  option: string;
}

export function buildStatOptionRange(
  optionCode: string,
  op: SpotlightStatOp,
  pct: number,
): string | null {
  switch (op) {
    case "gte":
      return `${optionCode}:${pct}:`;
    case "gt":
      return `${optionCode}:${pct + 1}:`;
    case "eq":
      return `${optionCode}:${pct}:${pct}`;
    case "lt":
      return pct <= 1 ? null : `${optionCode}:1:${pct - 1}`;
  }
}

export function buildSpotlightGroupedQueries(
  job: SpotlightJobId,
  slot: SpotlightSlot,
  statOp: SpotlightStatOp,
  statPct: number,
): SpotlightGroupedQuerySpec[] {
  if (slot === "weapon") {
    const optionCode = job === "magician" ? "20112" : "20011";
    const range = buildStatOptionRange(optionCode, statOp, statPct);
    if (!range) return [];
    return [{ itemCategory: "EQUIPMENT_WEAPON", option: `${range},20301:2:3` }];
  }

  const queries: SpotlightGroupedQuerySpec[] = [];
  for (const cat of ["EQUIPMENT_ARMOUR", "EQUIPMENT_ACCESSORY"]) {
    for (const stat of SPOTLIGHT_JOBS[job].stats) {
      const option = buildStatOptionRange(stat.optionCode, statOp, statPct);
      if (option) queries.push({ itemCategory: cat, option });
    }
  }
  return queries;
}

/**
 * Returns true when a custom (op, threshold) rule is strictly covered by the default
 * `gte:defaultThreshold` superset, allowing Cron to warm the default web UI cache and
 * filter in-memory for Discord push in a single scan.
 */
export function isCoveredByDefaultSuperset(
  job: SpotlightJobId,
  slot: SpotlightSlot,
  op: SpotlightStatOp,
  threshold: number,
): boolean {
  const def = defaultSpotlightThreshold(job, slot);
  if (op === "gte") return threshold >= def;
  if (op === "gt") return threshold + 1 >= def;
  if (op === "eq") return threshold >= def;
  return false;
}

export function filterSpotlightSuperset(
  superset: SpotlightResponse,
  targetOp: SpotlightStatOp,
  targetPct: number,
): SpotlightResponse | null {
  if (superset.statOp !== "gte") return null;

  const basePct = superset.statPct;
  const isCovered =
    (targetOp === "gte" && targetPct >= basePct) ||
    (targetOp === "gt" && targetPct + 1 >= basePct) ||
    (targetOp === "eq" && targetPct >= basePct);

  if (!isCovered) return null;

  const filtered: SpotlightVariant[] = [];
  for (const variant of superset.variants) {
    const evaluation = evaluateSpotlightVariant(variant.extra, superset.job, superset.slot, {
      op: targetOp,
      pct: targetPct,
    });
    if (!evaluation.matched) continue;
    filtered.push({
      ...variant,
      metricLabel: evaluation.metricLabel,
      metricValue: evaluation.metricValue,
      numericMetric: evaluation.numericMetric,
      matchedStat: evaluation.matchedStat,
      matchedStats: evaluation.matchedStats,
      ruleSummary: evaluation.ruleSummary,
    });
  }

  return {
    ...superset,
    statOp: targetOp,
    statPct: targetPct,
    totalMatches: filtered.length,
    variants: filtered,
  };
}

export function matchesStatThreshold(total: number, op: SpotlightStatOp, pct: number): boolean {
  if (total <= 0) return false;
  switch (op) {
    case "gte":
      return total >= pct;
    case "gt":
      return total > pct;
    case "eq":
      return total === pct;
    case "lt":
      return total < pct;
  }
}

export const WEAPON_SUBTYPE_OWNERS: Record<string, SpotlightJobId> = {
  OnehandedSword: "warrior",
  TwohandedSword: "warrior",
  OnehandedAxe: "warrior",
  TwohandedAxe: "warrior",
  OnehandedClub: "warrior",
  TwohandedClub: "warrior",
  Spear: "warrior",
  Polearm: "warrior",
  Bow: "archer",
  Crossbow: "archer",
  Wand: "magician",
  Staff: "magician",
  Claw: "thief",
  Dagger: "thief",
  Blade: "thief",
  Knuckle: "pirate",
  Gun: "pirate",
};

/**
 * Checks whether an item's required jobs (and weapon subtype when jobs is empty)
 * allow the given Spotlight job. Common armour/accessory with null/empty jobs matches all jobs.
 */
export function matchesJobRequirement(
  jobs: string[] | null | undefined,
  jobId: SpotlightJobId,
  slot?: SpotlightSlot,
  subType?: string | null,
): boolean {
  if (subType && Object.prototype.hasOwnProperty.call(WEAPON_SUBTYPE_OWNERS, subType)) {
    if (!jobs || jobs.length === 0) {
      return WEAPON_SUBTYPE_OWNERS[subType] === jobId;
    }
  }
  if (!jobs || jobs.length === 0) {
    return slot !== "weapon";
  }
  const target = SPOTLIGHT_JOBS[jobId].upstreamJob.toLowerCase();
  return jobs.some((j) => {
    const lower = j.trim().toLowerCase();
    return lower === target || lower === "common" || lower === "beginner";
  });
}

function readNumericStat(bucket: Record<string, unknown> | undefined, key: string): number {
  if (!bucket || typeof bucket !== "object") return 0;
  const val = Number(bucket[key]);
  return Number.isFinite(val) ? val : 0;
}

/**
 * Evaluates a single equipment variant's `extra` against Job Spotlight v1.3 rules.
 */
export function evaluateSpotlightVariant(
  rawExtra: ExtraRecord | null | undefined,
  jobId: SpotlightJobId,
  slot: SpotlightSlot,
  statFilter?: { op: SpotlightStatOp; pct: number },
): SpotlightEvaluation {
  const effectiveFilter = statFilter ?? {
    op: "gte" as const,
    pct: defaultSpotlightThreshold(jobId, slot),
  };
  const { grade, slots } = parsePotentialSlots(rawExtra);
  const decoded = decodePotentials(rawExtra);
  const potentials = decoded?.lines ?? [];
  const gradeLabel = grade != null ? (POTENTIAL_GRADE_LABELS_ZHTW[grade] ?? `#${grade}`) : null;

  const noMatch = (
    metricLabel: string,
    ruleSummary: string,
  ): SpotlightEvaluation => ({
    matched: false,
    grade,
    gradeLabel,
    potentials,
    metricLabel,
    metricValue: "",
    numericMetric: 0,
    matchedStat: null,
    matchedStats: [],
    ruleSummary,
  });

  if (slot === "weapon") {
    const targetOp = effectiveFilter.op;
    const targetVal = clampSpotlightThreshold(effectiveFilter.pct, jobId, "weapon");
    const opSym = SPOTLIGHT_STAT_OP_SYMBOLS[targetOp];

    if (grade == null || !ALLOWED_WEAPON_POTENTIAL_GRADES.has(grade)) {
      return noMatch("潛能等級不符", SPOTLIGHT_JOBS[jobId].weaponRuleLabel);
    }

    if (jobId === "magician") {
      let magicPctTotal = 0;
      for (const s of slots) {
        magicPctTotal += readNumericStat(s.gr, "c2");
      }
      const ruleText = `稀有 / 罕見・潛能魔攻 % ${opSym} ${targetVal}%`;
      if (!matchesStatThreshold(magicPctTotal, targetOp, targetVal)) {
        return noMatch("潛能魔攻%", ruleText);
      }
      return {
        matched: true,
        grade,
        gradeLabel,
        potentials,
        metricLabel: "潛能魔攻%",
        metricValue: `+${magicPctTotal}%`,
        numericMetric: magicPctTotal,
        matchedStat: null,
        matchedStats: [],
        ruleSummary: `${gradeLabel ?? ""}・潛能魔攻 +${magicPctTotal}%`,
      };
    }

    let physAttTotal = 0;
    for (const s of slots) {
      physAttTotal += readNumericStat(s.go, "c1");
    }
    const ruleText = `稀有 / 罕見・潛能物攻 ${opSym} ${targetVal}`;
    if (!matchesStatThreshold(physAttTotal, targetOp, targetVal)) {
      return noMatch("潛能物攻", ruleText);
    }
    return {
      matched: true,
      grade,
      gradeLabel,
      potentials,
      metricLabel: "潛能物攻",
      metricValue: `+${physAttTotal}`,
      numericMetric: physAttTotal,
      matchedStat: null,
      matchedStats: [],
      ruleSummary: `${gradeLabel ?? ""}・潛能物攻 +${physAttTotal}`,
    };
  }

  // armour_accessory: main stat % matching operator + percentage threshold
  const jobCfg = SPOTLIGHT_JOBS[jobId];
  const targetOp = effectiveFilter.op;
  const targetPct = clampSpotlightThreshold(effectiveFilter.pct, jobId, "armour_accessory");
  const hits: Array<{ label: MainStatLabel; total: number }> = [];

  for (const spec of jobCfg.stats) {
    let total = 0;
    for (const s of slots) {
      total += readNumericStat(s.gr, spec.statKey);
    }
    if (matchesStatThreshold(total, targetOp, targetPct)) {
      hits.push({ label: spec.statLabel, total });
    }
  }

  if (hits.length === 0) {
    const statLabel = jobCfg.stats.map((s) => s.statLabel).join(" / ");
    return noMatch("主屬%", `${statLabel} % ${SPOTLIGHT_STAT_OP_SYMBOLS[targetOp]} ${targetPct}%`);
  }

  const sortedHits = hits.toSorted((a, b) => b.total - a.total);
  const primary = sortedHits[0];

  return {
    matched: true,
    grade,
    gradeLabel,
    potentials,
    metricLabel: `${primary.label}%`,
    metricValue: `+${primary.total}%`,
    numericMetric: primary.total,
    matchedStat: primary.label,
    matchedStats: hits.map((h) => h.label),
    ruleSummary: `${hits.map((h) => `${h.label} +${h.total}%`).join(" / ")}`,
  };
}
