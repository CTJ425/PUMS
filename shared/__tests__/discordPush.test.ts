import { describe, expect, it } from "vitest";
import {
  buildSpotlightDiscordEmbeds,
  classifyDiscordError,
  pickNextScanTarget,
  resolveJobWebhookTarget,
  selectDealsToPush,
  type DiscordPushHistoryEntry,
} from "../discordPush.ts";
import {
  buildSpotlightGroupedQueries,
  isCoveredByDefaultSuperset,
  type SpotlightVariant,
} from "../spotlight.ts";

const JOB_WEBHOOK =
  "https://discord.com/api/webhooks/222222222222222222/zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA9876543210_-";

function makeVariant(id: string, minPrice: number): SpotlightVariant {
  return {
    variantId: id,
    itemCode: "code1",
    mainType: "WEAPON",
    subType: "Staff",
    nameKo: "불꽃 지팡이",
    jobs: ["Magician"],
    minPrice,
    maxPrice: minPrice,
    onSaleCount: 1,
    hasMoreListings: false,
    extra: null,
    grade: 3,
    gradeLabel: "罕見",
    potentials: ["魔攻 +6%", "魔攻 +6%"],
    metricLabel: "魔攻 +12%",
    metricValue: "+12%",
    numericMetric: 12,
    matchedStat: null,
    matchedStats: [],
    ruleSummary: "魔攻% ≥ 10%",
  };
}

describe("discordPush pure rule engine", () => {
  it("resolves per-job Discord webhook URLs and rejects invalid or empty URLs", () => {
    expect(resolveJobWebhookTarget(JOB_WEBHOOK)).toBe(JOB_WEBHOOK);
    expect(resolveJobWebhookTarget(null)).toBeNull();
    expect(resolveJobWebhookTarget("")).toBeNull();
    expect(resolveJobWebhookTarget("https://evil.example/api/webhooks/1/2")).toBeNull();
  });

  it("picks the stalest enabled (job, slot) with a configured webhook and skips disabled or unbound jobs", () => {
    const target = pickNextScanTarget([
      {
        jobId: "warrior",
        enabled: false,
        hasWebhook: true,
        pushWeapon: true,
        pushArmour: true,
        lastWeaponScannedAt: null,
        lastArmourScannedAt: null,
      },
      {
        jobId: "archer",
        enabled: true,
        hasWebhook: false, // no webhook bound -> skipped
        pushWeapon: true,
        pushArmour: true,
        lastWeaponScannedAt: null,
        lastArmourScannedAt: null,
      },
      {
        jobId: "magician",
        enabled: true,
        hasWebhook: true,
        pushWeapon: false,
        pushArmour: true,
        lastWeaponScannedAt: null,
        lastArmourScannedAt: null, // never scanned -> highest priority!
      },
    ]);
    expect(target).toEqual({ jobId: "magician", slot: "armour_accessory" });

    const noneBound = pickNextScanTarget([
      {
        jobId: "archer",
        enabled: true,
        hasWebhook: false,
        pushWeapon: true,
        pushArmour: true,
        lastWeaponScannedAt: null,
        lastArmourScannedAt: null,
      },
    ]);
    expect(noneBound).toBeNull();
  });

  it("deduplicates ALL sorted variants before slicing topN, respects maxPrice, and retriggers on price drop or cooldown", () => {
    const t0 = Date.parse("2026-11-30T06:00:00Z");
    const variants = [
      makeVariant("v1", 10_000_000), // already pushed at 10m within cooldown -> skip
      makeVariant("v2", 12_000_000), // already pushed at 15m -> price_drop!
      makeVariant("v3", 14_000_000), // already pushed at 14m within cooldown -> skip
      makeVariant("v4", 16_000_000), // already pushed at 16m within cooldown -> skip
      makeVariant("v5", 18_000_000), // already pushed 7h ago -> cooldown_elapsed!
      makeVariant("v6", 20_000_000), // already pushed within cooldown -> skip
      makeVariant("v7", 22_000_000), // brand new at rank #7 (must NOT be starved!)
      makeVariant("v8", 99_000_000), // exceeds maxPrice -> filtered out
    ];
    const recentIso = new Date(t0 - 30 * 60_000).toISOString();
    const oldIso = new Date(t0 - 7 * 3600 * 1000).toISOString();
    const history = new Map<string, DiscordPushHistoryEntry>([
      ["v1", { variantId: "v1", lastPushedPrice: 10_000_000, lastPushedAt: recentIso }],
      ["v2", { variantId: "v2", lastPushedPrice: 15_000_000, lastPushedAt: recentIso }],
      ["v3", { variantId: "v3", lastPushedPrice: 14_000_000, lastPushedAt: recentIso }],
      ["v4", { variantId: "v4", lastPushedPrice: 16_000_000, lastPushedAt: recentIso }],
      ["v5", { variantId: "v5", lastPushedPrice: 18_000_000, lastPushedAt: oldIso }],
      ["v6", { variantId: "v6", lastPushedPrice: 20_000_000, lastPushedAt: recentIso }],
    ]);

    const deals = selectDealsToPush({
      variants,
      historyByVariantId: history,
      maxPrice: 50_000_000,
      topN: 3,
      cooldownMinutes: 360,
      nowMs: t0,
    });
    expect(deals.map((d) => [d.variant.variantId, d.reason])).toEqual([
      ["v2", "price_drop"],
      ["v5", "cooldown_elapsed"],
      ["v7", "new"],
    ]);
  });

  it("builds shared Spotlight grouped queries for gte/gt/eq/lt and checks default superset coverage", () => {
    expect(buildSpotlightGroupedQueries("magician", "weapon", "lt", 1)).toEqual([]);
    expect(buildSpotlightGroupedQueries("magician", "weapon", "lt", 10)).toEqual([
      { itemCategory: "EQUIPMENT_WEAPON", option: "20112:1:9,20301:2:3" },
    ]);
    expect(buildSpotlightGroupedQueries("pirate", "armour_accessory", "gte", 15)).toHaveLength(4);

    expect(isCoveredByDefaultSuperset("warrior", "weapon", "gte", 32)).toBe(true);
    expect(isCoveredByDefaultSuperset("warrior", "weapon", "gte", 24)).toBe(false);
    expect(isCoveredByDefaultSuperset("archer", "armour_accessory", "eq", 15)).toBe(true);
    expect(isCoveredByDefaultSuperset("archer", "armour_accessory", "lt", 15)).toBe(false);
  });

  it("classifies deleted webhook 10015, rate limit 429, CF 1015/HTML blocks, and 5xx safely", () => {
    const webhookErr = classifyDiscordError(
      404,
      JSON.stringify({ code: 10015, message: "Unknown Webhook" }),
    );
    expect(webhookErr.codeKey).toBe("webhook_invalid");
    expect(webhookErr.disableJob).toBe(true);

    const rateErr = classifyDiscordError(429, JSON.stringify({ message: "Rate limited" }));
    expect(rateErr.codeKey).toBe("discord_rate_limited");
    expect(rateErr.disableJob).toBe(false);

    const cf1015 = classifyDiscordError(
      429,
      "<!DOCTYPE html><html><title>Error 1015 | Cloudflare</title></html>",
    );
    expect(cf1015.codeKey).toBe("discord_rate_limited");
    expect(cf1015.disableJob).toBe(false);

    const cf403 = classifyDiscordError(
      403,
      "<!DOCTYPE html><html><body>Cloudflare Access Denied Error 1010</body></html>",
    );
    expect(cf403.codeKey).toBe("discord_cf_blocked");
    expect(cf403.disableJob).toBe(false);

    const http502 = classifyDiscordError(502, "<html><body>502 Bad Gateway</body></html>");
    expect(http502.codeKey).toBe("discord_http_502");
    expect(http502.userMessageZh).toContain("HTTP 502");
  });

  it("builds zh-TW Discord Embeds with safe fallback thumbnail when PUBLIC_APP_URL is unset", () => {
    const embeds = buildSpotlightDiscordEmbeds({
      jobId: "magician",
      slot: "weapon",
      op: "gte",
      threshold: 10,
      deals: [{ variant: makeVariant("v1", 120_000_000), reason: "new" }],
      resolveZhTwName: () => "火焰長杖",
      avgPriceByVariantId: new Map([["v1", 150_000_000]]),
      publicAppUrl: "",
      nowIso: "2026-11-30T06:00:00.000Z",
    });
    expect(embeds).toHaveLength(1);
    expect(embeds[0].title).toContain("火焰長杖");
    expect(embeds[0].url).toBeUndefined(); // Avoids Discord 400 on relative URL
    expect((embeds[0].thumbnail as { url: string }).url).toContain("https://rebirth-maple.com/images/items/");
  });
});
