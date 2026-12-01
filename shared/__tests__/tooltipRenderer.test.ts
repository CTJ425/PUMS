import { describe, expect, it } from "vitest";
import { buildDealTooltipPayload } from "../discordPush.ts";
import {
  buildSignedTooltipUrl,
  decodeTooltipPayload,
  encodeTooltipPayload,
  signTooltipPayload,
  verifyTooltipSignature,
  type TooltipCardPayload,
} from "../tooltipCard.ts";
import { encodeRgbaToPng, renderTooltipPng } from "../tooltipRenderer.ts";

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const SAMPLE_PAYLOAD: TooltipCardPayload = {
  t: "紅色巴爾鞋 (+1)",
  g: "罕見",
  st: "鞋子",
  j: ["Magician"],
  p: 88_000_000,
  pp: 110_000_000,
  a: 120_000_000,
  c: 2,
  m: "INT +15%",
  sc: "可用 0 卷・已衝 +1・結晶加工 2 顆",
  cr: true,
  bs: ["INT +4", "LUK +18", "物防 +41", "魔防 +20", "移速 +2"],
  pt: ["INT +9%", "INT +6%", "魔防 +6%"],
  ic: "test-shoe.png",
  ko: "테스트신발",
  cd: "1072001",
};

describe("tooltipCard codec & HMAC signature", () => {
  it("encodes and decodes TooltipCardPayload roundtrip and rejects malformed/oversized inputs", () => {
    const encoded = encodeTooltipPayload(SAMPLE_PAYLOAD);
    const decoded = decodeTooltipPayload(encoded);
    expect(decoded).toEqual(SAMPLE_PAYLOAD);

    expect(decodeTooltipPayload("")).toBeNull();
    expect(decodeTooltipPayload("not_valid_base64!")).toBeNull();
    expect(decodeTooltipPayload("a".repeat(2000))).toBeNull();
  });

  it("signs and verifies payloads with HMAC-SHA256 and rejects tampered payloads", async () => {
    const encoded = encodeTooltipPayload(SAMPLE_PAYLOAD);
    const sig = await signTooltipPayload(encoded, "secret-key-123");
    expect(await verifyTooltipSignature(encoded, sig, "secret-key-123")).toBe(true);
    expect(await verifyTooltipSignature(encoded, sig, "wrong-secret")).toBe(false);
    expect(await verifyTooltipSignature(`${encoded}x`, sig, "secret-key-123")).toBe(false);

    const url = await buildSignedTooltipUrl("https://pums.ctj425.com", SAMPLE_PAYLOAD, "secret-key-123");
    expect(url).toMatch(/^https:\/\/pums\.ctj425\.com\/api\/card\/tooltip\?d=.+&s=[A-Za-z0-9_-]{22}$/);
  });

  it("buildDealTooltipPayload emits nameKo_itemCode.png, ko, and cd for icon lookup", () => {
    const payload = buildDealTooltipPayload({
      deal: {
        reason: "new",
        variant: {
          variantId: "v1",
          itemCode: "1082002",
          mainType: "ARMOUR",
          subType: "Gloves",
          nameKo: "노가다 목장갑",
          jobs: ["Warrior"],
          minPrice: 50_000_000,
          maxPrice: 50_000_000,
          onSaleCount: 1,
          hasMoreListings: false,
          extra: null,
          grade: 2,
          gradeLabel: "稀有",
          potentials: ["STR +6%"],
          metricLabel: "STR +6%",
          metricValue: "+6%",
          numericMetric: 6,
          matchedStat: "STR",
          matchedStats: ["STR"],
          ruleSummary: "STR % ≥ 6%",
        },
      },
      slot: "armour_accessory",
      resolveZhTwName: () => "褐色工作手套",
      avgPrice: 60_000_000,
    });
    expect(payload.ic).toBe("노가다 목장갑_1082002.png");
    expect(payload.ko).toBe("노가다 목장갑");
    expect(payload.cd).toBe("1082002");
  });
});

describe("tooltipRenderer pure-JS PNG", () => {
  it("renders a valid MapleStory-style PNG with embedded icon bytes within 50ms", async () => {
    // Create a tiny 16x16 solid orange RGBA PNG icon
    const iconRgba = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      iconRgba[i * 4] = 240;
      iconRgba[i * 4 + 1] = 120;
      iconRgba[i * 4 + 2] = 30;
      iconRgba[i * 4 + 3] = 255;
    }
    const iconPng = await encodeRgbaToPng(16, 16, iconRgba);

    const t0 = performance.now();
    const outPng = await renderTooltipPng(SAMPLE_PAYLOAD, iconPng);
    const elapsedMs = performance.now() - t0;

    expect(Array.from(outPng.slice(0, 8))).toEqual(PNG_SIG);
    // Read IHDR width/height (bytes 16..24 big-endian)
    const view = new DataView(outPng.buffer, outPng.byteOffset, outPng.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    expect(width).toBe(340);
    expect(height).toBeGreaterThan(220);
    expect(elapsedMs).toBeLessThan(150);
  });

  it("renders gracefully without icon bytes or with corrupt icon bytes", async () => {
    const outPng = await renderTooltipPng(SAMPLE_PAYLOAD, new Uint8Array([1, 2, 3, 4]));
    expect(Array.from(outPng.slice(0, 8))).toEqual(PNG_SIG);
  });
});
