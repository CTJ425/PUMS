import { describe, expect, it } from "vitest";
import { decodePotentials, parsePotentialSlots, translatePotentialText } from "../extraKeys.ts";
import { floor5MinBucket } from "../itemKey.ts";
import {
  evaluateSpotlightVariant,
  matchesJobRequirement,
  matchesStatThreshold,
} from "../spotlight.ts";

describe("floor5MinBucket", () => {
  it("floors dates to exact 5-minute UTC boundaries", () => {
    const d1 = new Date("2026-11-27T08:14:59.999Z");
    expect(floor5MinBucket(d1)).toBe("2026-11-27T08:10:00.000Z");

    const d2 = new Date("2026-11-27T08:15:00.000Z");
    expect(floor5MinBucket(d2)).toBe("2026-11-27T08:15:00.000Z");
  });
});

describe("parsePotentialSlots & decodePotentials", () => {
  it("parses __json__ string objects and appends % to gr stats", () => {
    const extra = {
      g1: "3",
      g2: '__json__:{"1":{"gr":{"b1":9}},"2":{"go":{"c1":14}},"3":{"gr":{"c2":6}}}',
    };
    const parsed = parsePotentialSlots(extra);
    expect(parsed.grade).toBe(3);
    expect(parsed.slots).toHaveLength(3);

    const decoded = decodePotentials(extra);
    expect(decoded).not.toBeNull();
    expect(decoded?.gradeLabel).toBe("罕見");
    expect(decoded?.lines).toEqual(["STR +9%", "物攻 +14", "魔攻 +6%"]);
  });

  it("translates Korean slot.text potential lines and removes Hangul", () => {
    expect(translatePotentialText("공격력 : +16")).toBe("物攻 +16");
    expect(translatePotentialText("올스탯 : +6%")).toBe("全屬性 +6%");
    expect(translatePotentialText("몬스터 방어력 15% 무시")).toBe("無視防禦 15%");
    expect(translatePotentialText("보스 데미지 : +30%")).toBe("BOSS傷 +30%");
    expect(translatePotentialText("피해의 3% MP 흡수")).toBe("傷害 3% MP 吸收");
    expect(translatePotentialText("크리티컬 확률 : +8%")).toBe("爆擊率 +8%");

    const decoded = decodePotentials({
      g1: "3",
      g2: {
        "1": { gr: { b1: 9 }, text: "올스탯 : +6%" },
        "2": { gr: { c1: 6 }, text: "공격력 : +6%" },
        "3": { go: { c4: 135 }, text: "마법방어력 : +135" },
      },
    });
    expect(decoded?.lines).toEqual(["全屬性 +6%", "物攻 +6%", "魔防 +135"]);
    for (const line of decoded?.lines ?? []) {
      expect(/[가-힣]/.test(line)).toBe(false);
    }
  });
});

describe("matchesStatThreshold", () => {
  it("evaluates gte, gt, eq, and lt accurately", () => {
    expect(matchesStatThreshold(9, "eq", 9)).toBe(true);
    expect(matchesStatThreshold(12, "eq", 9)).toBe(false);
    expect(matchesStatThreshold(12, "gt", 9)).toBe(true);
    expect(matchesStatThreshold(9, "gt", 9)).toBe(false);
    expect(matchesStatThreshold(9, "lt", 15)).toBe(true);
    expect(matchesStatThreshold(0, "lt", 15)).toBe(false);
    expect(matchesStatThreshold(15, "gte", 15)).toBe(true);
  });
});

describe("matchesJobRequirement", () => {
  it("matches explicit job, Common/Beginner, and excludes Thief Daggers from non-thief weapons", () => {
    expect(matchesJobRequirement(["Warrior"], "warrior", "weapon", "Spear")).toBe(true);
    expect(matchesJobRequirement(["Warrior"], "magician", "weapon", "Spear")).toBe(false);
    expect(matchesJobRequirement(null, "pirate", "armour_accessory", "Earring")).toBe(true);
    expect(matchesJobRequirement([], "archer", "armour_accessory", "Cape")).toBe(true);
    expect(matchesJobRequirement(["Common"], "thief", "armour_accessory", "Helmet")).toBe(true);
    expect(matchesJobRequirement(null, "warrior", "weapon", "Dagger")).toBe(false);
    expect(matchesJobRequirement([], "archer", "weapon", "Dagger")).toBe(false);
    expect(matchesJobRequirement([], "thief", "weapon", "Dagger")).toBe(true);
  });
});

describe("evaluateSpotlightVariant", () => {
  it("matches non-mage weapon when Rare/Unique and potential phys ATT >= 28", () => {
    const matching = evaluateSpotlightVariant(
      {
        g1: "3",
        g2: {
          "1": { go: { c1: 16 } },
          "2": { go: { c1: 12 } },
        },
      },
      "warrior",
      "weapon",
    );
    expect(matching.matched).toBe(true);
    expect(matching.metricValue).toBe("+28");

    const wrongGrade = evaluateSpotlightVariant(
      {
        g1: "1",
        g2: {
          "1": { go: { c1: 20 } },
          "2": { go: { c1: 10 } },
        },
      },
      "archer",
      "weapon",
    );
    expect(wrongGrade.matched).toBe(false);

    const tooLow = evaluateSpotlightVariant(
      {
        g1: "2",
        g2: {
          "1": { go: { c1: 14 } },
          "2": { go: { c1: 13 } },
        },
      },
      "thief",
      "weapon",
    );
    expect(tooLow.matched).toBe(false);
  });

  it("matches mage weapon only when Rare/Unique and 2+ Magic ATT % lines", () => {
    const dualLine = evaluateSpotlightVariant(
      {
        g1: "3",
        g2: {
          "1": { gr: { c2: 6 } },
          "2": { gr: { c2: 4 } },
          "3": { go: { c2: 10 } },
        },
      },
      "magician",
      "weapon",
    );
    expect(dualLine.matched).toBe(true);
    expect(dualLine.metricValue).toMatch(/2 排（\+10%）/);

    const singlePctPlusFlat = evaluateSpotlightVariant(
      {
        g1: "3",
        g2: {
          "1": { gr: { c2: 6 } },
          "2": { go: { c2: 14 } },
        },
      },
      "magician",
      "weapon",
    );
    expect(singlePctPlusFlat.matched).toBe(false);
  });

  it("matches armour & accessory main stat thresholds including custom =9%, >9%, <15%", () => {
    const pirateDex = evaluateSpotlightVariant(
      {
        g1: "2",
        g2: {
          "1": { gr: { b2: 9 } },
          "2": { gr: { b2: 6 } },
        },
      },
      "pirate",
      "armour_accessory",
    );
    expect(pirateDex.matched).toBe(true);
    expect(pirateDex.matchedStat).toBe("DEX");
    expect(pirateDex.matchedStats).toEqual(["DEX"]);

    const pirateBoth = evaluateSpotlightVariant(
      {
        g1: "3",
        g2: {
          "1": { gr: { b1: 9 } },
          "2": { gr: { b1: 6 } },
          "3": { gr: { b2: 15 } },
        },
      },
      "pirate",
      "armour_accessory",
    );
    expect(pirateBoth.matched).toBe(true);
    expect(pirateBoth.matchedStats).toEqual(["STR", "DEX"]);

    const exactNinePct = evaluateSpotlightVariant(
      {
        g1: "1",
        g2: {
          "1": { gr: { b1: 6 } },
          "2": { gr: { b1: 3 } },
        },
      },
      "warrior",
      "armour_accessory",
      { op: "eq", pct: 9 },
    );
    expect(exactNinePct.matched).toBe(true);
    expect(exactNinePct.metricValue).toBe("+9%");
    expect(exactNinePct.numericMetric).toBe(9);

    const gtNinePct = evaluateSpotlightVariant(
      {
        g1: "1",
        g2: {
          "1": { gr: { b1: 6 } },
          "2": { gr: { b1: 3 } },
        },
      },
      "warrior",
      "armour_accessory",
      { op: "gt", pct: 9 },
    );
    expect(gtNinePct.matched).toBe(false);

    const ltFifteenZero = evaluateSpotlightVariant(
      {
        g1: "1",
        g2: {
          "1": { go: { c8: 100 } },
        },
      },
      "warrior",
      "armour_accessory",
      { op: "lt", pct: 15 },
    );
    expect(ltFifteenZero.matched).toBe(false);
  });
});
