import { describe, expect, it } from "vitest";
import {
  OPTION_CODE_DEFS,
  hasAllStatConflict,
  isValidOptionFilter,
  parseOptionQuery,
  serializeOptionQuery,
  serializeOptionUrlQuery,
} from "../optionCodes.ts";
import { computePeriodAvgMedian, toEpochMs } from "../marketMath.ts";
import {
  buildItemOptionExtraParams,
  buildTimeseriesExtraParams,
  decodePotentials,
  matchesTargetExtra,
  normalizeExtra,
  parseEquipmentMetadata,
} from "../extraKeys.ts";
import { canonicalizeItemKey, floor15MinBucket } from "../itemKey.ts";
import { FALLBACK_CATEGORY_TREE, mergeCategoryTree, resolveCategoryApiParams } from "../categories.ts";
import { formatRelativeTime } from "../../src/lib/format.ts";

describe("optionCodes (67 official codes)", () => {
  it("contains exactly 67 official 5-digit codes", () => {
    expect(OPTION_CODE_DEFS).toHaveLength(67);
  });

  it("expands 20105 allStat% into 20101..20104 sorted ascending", () => {
    const query = serializeOptionQuery([
      { code: 20105, min: 6 },
      { code: 20301, min: 2, max: 2 },
    ]);
    expect(query).toBe("20101:6:,20102:6:,20103:6:,20104:6:,20301:2:2");
  });

  it("enforces mutual exclusion between 20105 and 20101..20104", () => {
    expect(hasAllStatConflict(20105, [20101])).toBe(true);
    expect(hasAllStatConflict(20103, [20105])).toBe(true);
    expect(hasAllStatConflict(20111, [20105])).toBe(false);
  });

  it("validates choice, toggle, and pkKnockback max bound 120", () => {
    expect(isValidOptionFilter({ code: 20301, min: 2, max: 2 })).toBe(true);
    expect(isValidOptionFilter({ code: 20301, min: 1, max: 2 })).toBe(false);
    expect(isValidOptionFilter({ code: 20201, min: 1, max: 1 })).toBe(true);
    expect(isValidOptionFilter({ code: 20201, min: 0, max: 1 })).toBe(false);
    expect(isValidOptionFilter({ code: 20143, min: 120 })).toBe(true);
    expect(isValidOptionFilter({ code: 20143, min: 121 })).toBe(false);
  });

  it("parses URL option string with max 5 UI conditions", () => {
    const parsed = parseOptionQuery("10011:10:,20301:2:2,20201:1:1,11005:50:100,12002:5:,10001:5:");
    expect(parsed).toHaveLength(5);
  });
});

describe("extraKeys & itemKey parity", () => {
  const sampleOption = {
    c12: "8",
    e3: "7",
    e1: "0",
    c1: "102",
    g1: "1",
    g2: {
      "2": { id: "s6radxa2wdyeo", text: "INT : +5", go: { b3: 5 } },
      "1": { id: "pcreu2subrtty", text: "공격력 : +10", go: { c1: 10 } },
    },
  };

  it("strips e1=0, omits g2/m1 from /itemOption params, and keeps canonical g2 for timeseries", () => {
    const norm = normalizeExtra(sampleOption);
    expect(norm.e1).toBeUndefined();
    expect(norm.g2).toBeTruthy();

    const itemOptParams = buildItemOptionExtraParams(norm);
    expect(itemOptParams["extra[c1]"]).toBe("102");
    expect(itemOptParams["extra[g2]"]).toBeUndefined();

    const tsParams = buildTimeseriesExtraParams(norm);
    expect(tsParams["extra[g2]"]).toBe(norm.g2);
  });

  it("post-filters listings accurately when g2 potential lines differ", () => {
    const target = normalizeExtra(sampleOption);
    expect(matchesTargetExtra(sampleOption, target)).toBe(true);

    const otherPotential = {
      ...sampleOption,
      g2: {
        "1": { id: "x", text: "STR : +5", go: { b1: 5 } },
      },
    };
    expect(matchesTargetExtra(otherPotential, target)).toBe(false);
  });

  it("decodes potential grade and translates Korean lines", () => {
    const decoded = decodePotentials(sampleOption);
    expect(decoded?.grade).toBe(1);
    expect(decoded?.gradeLabel).toBe("特殊");
    expect(decoded?.lines).toEqual(["物攻 +10", "INT +5"]);
  });

  it("builds deterministic item_key and 15-min UTC buckets", () => {
    const key1 = canonicalizeItemKey("WEAPON", "Polearm", "56rqqgjwnl2dc", { c1: "102", e3: "7" });
    const key2 = canonicalizeItemKey("WEAPON", "Polearm", "56rqqgjwnl2dc", { e3: "7", c1: "102", e1: 0 });
    expect(key1).toBe(key2);
    expect(key1).toBe("WEAPON:Polearm:56rqqgjwnl2dc::c1=102&e3=7");

    expect(canonicalizeItemKey("ETC", null, "l7ebfkfoo64vq")).toBe("ETC:_:l7ebfkfoo64vq::*");
    expect(floor15MinBucket(new Date("2026-11-27T07:22:45.123Z"))).toBe("2026-11-27T07:15:00.000Z");
  });
});

describe("categories mapping", () => {
  it("requires subtype on top-level EQUIPMENT and maps Gloves to ACCESSORY", () => {
    expect(resolveCategoryApiParams(FALLBACK_CATEGORY_TREE, "EQUIPMENT")).toEqual({
      itemCategory: undefined,
      itemMainType: "EQUIPMENT",
      itemSubType: undefined,
      requiresSubtype: true,
      supportsOptionFilters: false,
      supportsJobFilter: true,
    });

    expect(resolveCategoryApiParams(FALLBACK_CATEGORY_TREE, "Gloves")).toEqual({
      itemCategory: undefined,
      itemMainType: "ACCESSORY",
      itemSubType: "Gloves",
      requiresSubtype: false,
      supportsOptionFilters: true,
      supportsJobFilter: true,
    });

    expect(resolveCategoryApiParams(FALLBACK_CATEGORY_TREE, "Blade")).toEqual({
      itemCategory: undefined,
      itemMainType: "SHIELD",
      itemSubType: "Blade",
      requiresSubtype: false,
      supportsOptionFilters: true,
      supportsJobFilter: true,
    });

    expect(resolveCategoryApiParams(FALLBACK_CATEGORY_TREE, "CONSUME").supportsJobFilter).toBe(
      false,
    );
  });
});

describe("formatRelativeTime", () => {
  it("normalizes KST-shifted upstream epoch-ms timestamps", () => {
    const now = Date.now();
    const kstTwoMinsAgo = String(now + 9 * 3600 * 1000 - 2 * 60 * 1000);
    expect(formatRelativeTime(kstTwoMinsAgo)).toBe("2 分前");

    const kstJustNow = String(now + 9 * 3600 * 1000 - 15 * 1000);
    expect(formatRelativeTime(kstJustNow)).toBe("剛剛");
  });

  it("keeps standard UTC ISO timestamps untouched", () => {
    const fiveMinsAgoIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(formatRelativeTime(fiveMinsAgoIso)).toBe("5 分前");
  });
});

describe("parseEquipmentMetadata", () => {
  it("extracts ordered stats, scroll slots, scrolled count, and maker crafting gems", () => {
    const weaponExtra = {
      c12: "5",
      e2: "7",
      e1: "5",
      e3: "0",
      m2: "1",
      m1: { "1": "nijclcwqgf25w", "2": "nijclcwqgf25w", "3": "nijclcwqgf25w" },
      b1: "5",
      c1: "103",
      c3: "0",
    };
    const meta = parseEquipmentMetadata(weaponExtra);
    expect(meta.stats).toEqual(["物攻 +103", "STR +5", "攻速 5"]);
    expect(meta.upgradeRemaining).toBe(0);
    expect(meta.scrollApplied).toBe(5);
    expect(meta.scrollAttempts).toBe(7);
    expect(meta.isCrafted).toBe(true);
    expect(meta.makerGemCodes).toEqual([
      "nijclcwqgf25w",
      "nijclcwqgf25w",
      "nijclcwqgf25w",
    ]);

    const cleanCape = parseEquipmentMetadata({ c3: "28", c4: "35", e3: "5" });
    expect(cleanCape.stats).toEqual(["物防 +28", "魔防 +35"]);
    expect(cleanCape.upgradeRemaining).toBe(5);
    expect(cleanCape.scrollApplied).toBeNull();
    expect(cleanCape.isCrafted).toBe(false);
  });
});

describe("shared parity & math helpers (v0.1.0)", () => {
  it("normalizes c5/c14 extra aliases into canonical c4/c13", () => {
    expect(normalizeExtra({ c5: "20", c14: "5" })).toEqual({ c4: "20", c13: "5" });
  });

  it("round-trips 20105 in URL serialization without expanding into 4 codes", () => {
    const filters = [
      { code: 20105, min: 9 },
      { code: 20301, min: 1, max: 1 },
    ];
    const urlStr = serializeOptionUrlQuery(filters);
    expect(urlStr).toBe("20105:9:,20301:1:1");
    expect(parseOptionQuery(urlStr)).toEqual(filters);
  });

  it("computes identical weighted average & median across valid timeseries buckets", () => {
    const stats = computePeriodAvgMedian([
      { bucketDate: "2026-11-01", sampleCount: 3, totalQuantity: 3, averagePrice: 1000, medianPrice: 900, minPrice: 800, maxPrice: 1200 },
      { bucketDate: "2026-11-02", sampleCount: 1, totalQuantity: 1, averagePrice: 2000, medianPrice: 1900, minPrice: 1800, maxPrice: 2200 },
      { bucketDate: "2026-11-03", sampleCount: 0, totalQuantity: 0, averagePrice: 0, medianPrice: 0, minPrice: 0, maxPrice: 0 },
    ]);
    expect(stats).toEqual({
      avgPrice: 1250,
      medianPrice: 1400,
      sampleDays: 2,
    });
  });

  it("converts KST-shifted numeric epoch to UTC epoch ms", () => {
    const now = Date.now();
    const kstTwoMinAgo = now + 9 * 3600 * 1000 - 120_000;
    const utcMs = toEpochMs(String(kstTwoMinAgo));
    expect(Math.abs(utcMs - (now - 120_000))).toBeLessThan(2000);
  });

  it("recursively preserves fallback apiCategory and apiMainType when merging upstream category tree", () => {
    const merged = mergeCategoryTree([
      {
        label: "장비",
        value: "EQUIPMENT",
        children: [
          {
            label: "방어구",
            value: "ARMOUR",
            children: [
              { label: "모자", value: "Helmet" },
              { label: "전신", value: "Longcoat" },
            ],
          },
        ],
      },
    ]);
    const armourParams = resolveCategoryApiParams(merged, "ARMOUR");
    expect(armourParams.itemCategory).toBe("EQUIPMENT_ARMOUR");
    expect(armourParams.itemMainType).toBeUndefined();

    const helmetParams = resolveCategoryApiParams(merged, "Helmet");
    expect(helmetParams.itemMainType).toBe("ACCESSORY");
    expect(helmetParams.itemSubType).toBe("Helmet");
  });
});
