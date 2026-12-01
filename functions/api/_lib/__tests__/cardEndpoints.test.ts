import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSignedBoardUrl, buildSignedTooltipUrl, type TooltipCardPayload, type Top5BoardPayload } from "../../../../shared/tooltipCard.ts";
import { encodeRgbaToPng } from "../../../../shared/tooltipRenderer.ts";
import { onRequestGet as boardHandler } from "../../card/board.ts";
import { onRequestGet as tooltipHandler } from "../../card/tooltip.ts";
import { buildIconMapPayloadFromRaw } from "../itemIcons.ts";
import type { PagesEnv } from "../upstream.ts";

const SECRET = "sb_secret_card_endpoint_test";
const ENV: PagesEnv = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: SECRET,
};

function makeCtx(request: Request, env: PagesEnv = ENV) {
  const tasks: Promise<unknown>[] = [];
  return {
    request,
    env,
    params: {},
    data: {},
    functionPath: "",
    next: async () => new Response("Not found", { status: 404 }),
    waitUntil: (p: Promise<unknown>) => {
      tasks.push(p);
    },
    passThroughOnException: () => {},
    _tasks: tasks,
  } as unknown as Parameters<PagesFunction<PagesEnv>>[0] & { _tasks: Promise<unknown>[] };
}

const SAMPLE_TIP: TooltipCardPayload = {
  t: "褐色工作手套 (+2)",
  g: "罕見",
  st: "手套",
  j: ["Warrior"],
  p: 50_000_000,
  c: 1,
  m: "STR +15%",
  sc: "可用 2 卷・已衝 +2・未加工",
  bs: ["STR +4"],
  pt: ["STR +9%", "STR +6%"],
  ic: "노가다 목장갑_1082002.png",
  ko: "노가다 목장갑",
  cd: "1082002",
};

const SAMPLE_BOARD: Top5BoardPayload = {
  jb: "劍士",
  sl: "武器",
  ru: "物攻 ≥ 28",
  ts: "21:00",
  it: [
    {
      r: 1,
      t: "銀製龍騎士雙手劍 (+5)",
      g: "罕見",
      st: "雙手劍",
      p: 50_000_000,
      a: 70_000_000,
      c: 2,
      m: "物攻 +32",
      sc: "餘2卷/+5",
      pt: "物攻+16/物攻+16",
      tag: "CROWN",
      ic: "나무 야구 방망이_1402009.png",
    },
  ],
};

describe("Card Endpoints (/api/card/tooltip & /api/card/board) & Icon Map (Phase 3 TDD)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts itemId, marketItemId, and compact Korean name from GameInfoItem JSON", () => {
    const raw = JSON.stringify([
      { itemId: 1082002, marketItemId: "1082002", name: "노가다 목장갑", img: "/images/items/노가다 목장갑_1082002.png" },
      { itemId: 1050999, marketItemId: "56rqqgjwnl2dc", name: "다크 카테", img: "/images/items/gi_Longcoat_vsfbdkqcx4cnq.png" },
    ]);
    const map = buildIconMapPayloadFromRaw(raw);
    expect(map).not.toBeNull();
    expect(map!.byCode["1082002"]).toBe("노가다 목장갑_1082002.png");
    expect(map!.byCode["56rqqgjwnl2dc"]).toBe("gi_Longcoat_vsfbdkqcx4cnq.png");
    expect(map!.byCode["1050999"]).toBe("gi_Longcoat_vsfbdkqcx4cnq.png");
    expect(map!.byKo["다크카테"]).toBe("gi_Longcoat_vsfbdkqcx4cnq.png");
  });

  it("rejects tampered signatures with 403 on both /api/card/tooltip and /api/card/board", async () => {
    const r1 = await tooltipHandler(
      makeCtx(new Request("https://pums.ctj425.com/api/card/tooltip?d=abc&s=bad")),
    );
    expect(r1.status).toBe(403);

    const r2 = await boardHandler(
      makeCtx(new Request("https://pums.ctj425.com/api/card/board?d=abc&s=bad")),
    );
    expect(r2.status).toBe(403);
  });

  it("returns max-age=86400 immutable when icon succeeds and downgrades to max-age=60 on icon fetch failure", async () => {
    const tinyPng = await encodeRgbaToPng(16, 16, new Uint8Array(16 * 16 * 4).fill(200));
    const url = await buildSignedTooltipUrl("https://pums.ctj425.com", SAMPLE_TIP, SECRET);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array(tinyPng), { status: 200, headers: { "Content-Type": "image/png" } }),
    );
    const okRes = await tooltipHandler(makeCtx(new Request(url)));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Content-Type")).toBe("image/png");
    expect(okRes.headers.get("Cache-Control")).toContain("max-age=86400");

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("timeout", { status: 504 }));
    const failIconRes = await tooltipHandler(makeCtx(new Request(url)));
    expect(failIconRes.status).toBe(200);
    expect(failIconRes.headers.get("Cache-Control")).toBe("public, max-age=60");
  });

  it("renders a valid 920px wide Top-5 Ranking Board PNG via /api/card/board", async () => {
    const tinyPng = await encodeRgbaToPng(16, 16, new Uint8Array(16 * 16 * 4).fill(180));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array(tinyPng), { status: 200, headers: { "Content-Type": "image/png" } }),
    );

    const url = await buildSignedBoardUrl("https://pums.ctj425.com", SAMPLE_BOARD, SECRET);
    expect(url).not.toBeNull();
    const res = await boardHandler(makeCtx(new Request(url!)));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    const buf = new Uint8Array(await res.arrayBuffer());
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    expect(view.getUint32(16)).toBe(920);
  });
});
