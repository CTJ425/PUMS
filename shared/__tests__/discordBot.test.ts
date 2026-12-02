import { describe, expect, it } from "vitest";
import {
  applySpotlightInteraction,
  buildBotPriceMessage,
  buildBotSpotlightMessage,
  buildSpotlightComponents,
  decodeSpotlightCustomId,
  encodeSpotlightCustomId,
  verifyDiscordSignature,
} from "../discordBot.ts";
import { parseDiscordNaturalQuery } from "../discordNlParser.ts";
import { buildTop5BoardPayload } from "../discordPush.ts";
import type { SpotlightVariant } from "../spotlight.ts";
import { decodeTop5BoardPayload, encodeTop5BoardPayload } from "../tooltipCard.ts";

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function makeVariant(idx: number, price: number): SpotlightVariant {
  return {
    variantId: `WEAPON:Wand:code${idx}::`,
    nameKo: `완드${idx}`,
    itemCode: `code${idx}`,
    mainType: "WEAPON",
    subType: "Wand",
    minPrice: price,
    maxPrice: price,
    onSaleCount: 2,
    hasMoreListings: false,
    extra: {},
    grade: 4,
    gradeLabel: "傳說",
    metricLabel: `魔攻 +${12 + idx}`,
    metricValue: `+${12 + idx}`,
    numericMetric: 12 + idx,
    matchedStat: "INT",
    matchedStats: ["INT"],
    ruleSummary: "魔攻 >= 10",
    potentials: ["魔力 +6%"],
    jobs: ["magician"],
  };
}

describe("parseDiscordNaturalQuery (rule-based NL parser)", () => {
  it("parses job + slot + threshold + Chinese price units", () => {
    const q1 = parseDiscordNaturalQuery("法師武器 15以上 5億以下 最便宜");
    expect(q1).toMatchObject({
      kind: "spotlight",
      jobId: "magician",
      slot: "weapon",
      op: "gte",
      threshold: 15,
      maxPrice: 500_000_000,
      page: 1,
    });

    const q2 = parseDiscordNaturalQuery("弓箭手防具 20% 2.5e以內 第2頁");
    expect(q2).toMatchObject({
      kind: "spotlight",
      jobId: "archer",
      slot: "armour_accessory",
      op: "gte",
      threshold: 20,
      maxPrice: 250_000_000,
      page: 2,
    });

    const q3 = parseDiscordNaturalQuery("劍士 TOP 10");
    expect(q3).toMatchObject({
      kind: "spotlight",
      jobId: "warrior",
      slot: "weapon",
      op: "gte",
      threshold: 28,
      maxPrice: null,
      page: 1,
    });
  });

  it("routes non-job item queries to bilingual price search and strips filler words", () => {
    const q = parseDiscordNaturalQuery("幫我查一下 混沌卷軸 5000萬以下 價格");
    expect(q).toMatchObject({
      kind: "price",
      query: "混沌卷軸",
      maxPrice: 50_000_000,
    });
  });

  it("returns help on empty input", () => {
    const q = parseDiscordNaturalQuery("   ");
    expect(q.kind).toBe("help");
  });
});

describe("Discord Bot Ed25519 signature, interactive menus, and Top-10 board", () => {
  it("verifies valid Ed25519 signature and rejects tampered body", async () => {
    const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const timestamp = "1733120000";
    const body = JSON.stringify({ type: 1 });
    const sigBuf = await crypto.subtle.sign(
      { name: "Ed25519" },
      kp.privateKey,
      new TextEncoder().encode(timestamp + body),
    );
    const sigHex = toHex(new Uint8Array(sigBuf));
    const pubHex = toHex(pubRaw);

    expect(
      await verifyDiscordSignature({
        publicKeyHex: pubHex,
        signatureHex: sigHex,
        timestamp,
        rawBody: body,
      }),
    ).toBe(true);

    expect(
      await verifyDiscordSignature({
        publicKeyHex: pubHex,
        signatureHex: sigHex,
        timestamp,
        rawBody: body + " ",
      }),
    ).toBe(false);
  });

  it("round-trips spotlight component custom_id and applies state transitions", () => {
    const state = {
      jobId: "warrior" as const,
      slot: "weapon" as const,
      op: "gte" as const,
      threshold: 28,
      maxPrice: 300_000_000,
      page: 1 as const,
    };
    const cid = encodeSpotlightCustomId("page", state, "2");
    expect(cid.length).toBeLessThanOrEqual(100);
    const decoded = decodeSpotlightCustomId(cid);
    expect(decoded).not.toBeNull();
    const next = applySpotlightInteraction(decoded!);
    expect(next.page).toBe(2);
    expect(next.maxPrice).toBe(300_000_000);

    const slotCid = encodeSpotlightCustomId("slot", state, "a");
    const nextSlot = applySpotlightInteraction(decodeSpotlightCustomId(slotCid)!);
    expect(nextSlot.slot).toBe("armour_accessory");
    expect(nextSlot.threshold).toBe(15);
    expect(nextSlot.page).toBe(1);

    const components = buildSpotlightComponents(state, 8, "https://dev.pums.pages.dev");
    expect(components).toHaveLength(2);
  });

  it("encodes and decodes #6..#10 board payloads cleanly", async () => {
    const variants = Array.from({ length: 10 }, (_, i) => makeVariant(i + 1, (i + 1) * 10_000_000));
    const page2Payload = buildTop5BoardPayload({
      jobId: "magician",
      slot: "weapon",
      op: "gte",
      threshold: 10,
      variants: variants.slice(5, 10),
      resolveZhTwName: (ko) => ko,
      snapshotTimeLabel: "21:00 TST",
      rankOffset: 5,
    });
    expect(page2Payload.it.map((i) => i.r)).toEqual([6, 7, 8, 9, 10]);

    const encoded = await encodeTop5BoardPayload(page2Payload);
    const decoded = await decodeTop5BoardPayload(encoded);
    expect(decoded?.it.map((i) => i.r)).toEqual([6, 7, 8, 9, 10]);

    const msg = buildBotSpotlightMessage({
      state: {
        jobId: "magician",
        slot: "weapon",
        op: "gte",
        threshold: 10,
        maxPrice: null,
        page: 2,
      },
      variants,
      resolveZhTwName: (ko) => ko,
      snapshotTimeLabel: "21:00 TST",
      nowIso: "2026-12-02T09:00:00.000Z",
    });
    expect(JSON.stringify(msg)).toContain("#6–#10");

    const priceMsg = buildBotPriceMessage({
      query: "混沌卷軸",
      items: [
        {
          nameZh: "混沌卷軸 60%",
          nameKo: "혼돈의 주문서 60%",
          minPrice: 12_000_000,
          onSaleCount: 5,
          avgPrice30d: 15_000_000,
        },
      ],
      nowIso: "2026-12-02T09:00:00.000Z",
    });
    expect(JSON.stringify(priceMsg)).toContain("混沌卷軸 60%");
    expect(JSON.stringify(priceMsg)).toContain("-20%");
  });
});
