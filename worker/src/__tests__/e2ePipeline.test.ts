import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestGet as boardHandler } from "../../../functions/api/card/board.ts";
import { onRequestGet as tooltipHandler } from "../../../functions/api/card/tooltip.ts";
import type { PagesEnv } from "../../../functions/api/_lib/upstream.ts";
import { resetLocaleCacheForTests, runWatchlistSync, type CronEnv } from "../index.ts";

const SHARED_SECRET = "sb_secret_e2e_signing_key_123456";
const PUBLIC_APP_URL = "https://pums.ctj425.com";
const WEBHOOK_URL =
  "https://discord.com/api/webhooks/987654321012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_abcde";

const CRON_ENV: CronEnv = {
  SUPABASE_URL: "https://e2e.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: SHARED_SECRET,
  PUBLIC_APP_URL,
};

const PAGES_ENV: PagesEnv = {
  SUPABASE_URL: "https://e2e.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: SHARED_SECRET,
};

const ITEM = {
  itemCode: "1402001",
  itemMainType: "Weapon",
  itemSubType: "TwohandedSword",
  itemName: "은제용기사양손검",
  itemRequirement: { jobs: ["Warrior"] },
  minPrice: 55_000_000,
  maxPrice: 65_000_000,
  onSaleCount: 2,
  itemOption: {
    g1: "3",
    g2: '__json__:{"1":{"go":{"c1":16}},"2":{"go":{"c1":16}},"3":{"gr":{"b1":6}}}',
  },
};

function readPngDims(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

function makePagesCtx(url: string) {
  return {
    request: new Request(url),
    env: PAGES_ENV,
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: () => Promise.resolve(new Response()),
    data: {},
    functionPath: "",
  } as unknown as Parameters<PagesFunction<PagesEnv>>[0];
}

describe("PUMS v1.0 End-to-End Pipeline (Cron Sweep -> Signed Tooltip PNG -> Zero Dup -> Summary -> Signed Board PNG)", () => {
  beforeEach(() => {
    resetLocaleCacheForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("executes full lifecycle end-to-end with real HMAC verification and real @2x PNG rendering", async () => {
    // In-memory Supabase state shared across all 3 ticks
    let configRow: Record<string, unknown> = {
      id: "default",
      enabled: true,
      cooldown_minutes: 360,
      top_n: 3,
      push_on_price_drop: false,
      min_drop_pct: 5,
      summary_enabled: true,
      summary_hours_tw: [12, 21],
      summary_replace_previous: false,
      last_summary_slot_key: null,
    };
    let warriorRule: Record<string, unknown> = {
      job_id: "warrior",
      enabled: true,
      webhook_url: WEBHOOK_URL,
      webhook_id: "987654321012345678",
      push_weapon: true,
      weapon_op: "gte",
      weapon_threshold: 28,
      weapon_max_price: null,
      push_armour: false,
      armour_op: "gte",
      armour_threshold: 15,
      armour_max_price: null,
      weapon_baseline_seeded: true,
      armour_baseline_seeded: true,
      last_weapon_scanned_at: null,
      last_armour_scanned_at: null,
      last_summary_message_ids: {},
      last_summary_top5: {},
    };
    const snapshots = new Map<string, Record<string, unknown>>();
    const historyRows = new Map<string, Record<string, unknown>>();
    const discordDeliveries: Array<{ username?: string; embeds?: Array<{ image?: { url?: string } }> }> = [];
    let optionsApiCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();

        if (url.includes("/api/marketplace/status")) {
          return new Response(JSON.stringify({ code: "SUCCESS", data: { closed: false } }), { status: 200 });
        }
        if (url.includes("/api/marketplace/items/grouped?")) {
          return new Response(JSON.stringify({ code: "SUCCESS", data: { items: [ITEM], hasNext: false } }), {
            status: 200,
          });
        }
        if (url.includes("/api/marketplace/items/grouped/options?")) {
          optionsApiCalls += 1;
          return new Response(JSON.stringify({ code: "SUCCESS", data: { items: [ITEM], hasNext: false } }), {
            status: 200,
          });
        }
        if (url.includes("/api/dict/name-locale")) {
          return new Response(JSON.stringify({ "1": { ko: "은제용기사양손검", zhTw: "銀製龍騎士雙手劍" } }), {
            status: 200,
          });
        }
        if (url.includes("/rest/v1/discord_push_config")) {
          if (method === "GET") return new Response(JSON.stringify([configRow]), { status: 200 });
          if (method === "PATCH") {
            const patch = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            if (configRow.last_summary_slot_key === patch.last_summary_slot_key) {
              return new Response(JSON.stringify([]), { status: 200 });
            }
            configRow = { ...configRow, ...patch };
            return new Response(JSON.stringify([configRow]), { status: 200 });
          }
        }
        if (url.includes("/rest/v1/discord_job_rules")) {
          if (method === "GET") return new Response(JSON.stringify([warriorRule]), { status: 200 });
          if (method === "PATCH") {
            warriorRule = { ...warriorRule, ...(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>) };
            return new Response(null, { status: 204 });
          }
        }
        if (url.includes("/rest/v1/spotlight_snapshots")) {
          if (method === "GET") {
            return new Response(JSON.stringify([...snapshots.values()]), { status: 200 });
          }
          if (method === "POST") {
            const row = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            snapshots.set(String(row.scope_key), row);
            return new Response(null, { status: 201 });
          }
        }
        if (url.includes("/rest/v1/discord_push_history")) {
          if (method === "GET") {
            return new Response(JSON.stringify([...historyRows.values()]), { status: 200 });
          }
          if (method === "POST") {
            const rows = JSON.parse(String(init?.body ?? "[]")) as Array<Record<string, unknown>>;
            for (const r of rows) historyRows.set(String(r.variant_id), r);
            return new Response(null, { status: 201 });
          }
          if (method === "PATCH") {
            return new Response(null, { status: 204 });
          }
        }
        if (url.includes("/rest/v1/benchmark_cache")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.startsWith("https://discord.com/api/webhooks/")) {
          discordDeliveries.push(
            JSON.parse(String(init?.body ?? "{}")) as {
              username?: string;
              embeds?: Array<{ image?: { url?: string } }>;
            },
          );
          return new Response(null, { status: 204 });
        }
        // Fallback for icon fetch during PNG render
        return new Response("Not Found", { status: 404 });
      }),
    );

    // ── Tick 1 (20:50 TST): New deal discovered -> pushed with signed Tooltip URL ──
    const tick1Time = new Date("2026-12-01T12:50:00.000Z"); // 20:50 TST
    const res1 = await runWatchlistSync(CRON_ENV, tick1Time, { requestSpacingMs: 0, runWatchlist: false });
    expect(res1.spotlightDealsPushed).toBe(1);
    expect(discordDeliveries).toHaveLength(1);
    const tooltipUrl = discordDeliveries[0].embeds?.[0]?.image?.url ?? "";
    expect(tooltipUrl).toContain(`${PUBLIC_APP_URL}/api/card/tooltip?d=`);

    // Actually render the signed Tooltip URL through the real Pages Function!
    const tooltipRes = await tooltipHandler(makePagesCtx(tooltipUrl));
    expect(tooltipRes.status).toBe(200);
    expect(tooltipRes.headers.get("Content-Type")).toBe("image/png");
    const tooltipPng = new Uint8Array(await tooltipRes.arrayBuffer());
    expect(Array.from(tooltipPng.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(readPngDims(tooltipPng).width).toBe(680); // @2x width!

    // ── Tick 2 (20:54 TST): Same market state -> 0 /grouped/options calls & 0 duplicate pushes ──
    const optionsBeforeTick2 = optionsApiCalls;
    const tick2Time = new Date("2026-12-01T12:54:00.000Z"); // 20:54 TST
    const res2 = await runWatchlistSync(CRON_ENV, tick2Time, { requestSpacingMs: 0, runWatchlist: false });
    expect(optionsApiCalls).toBe(optionsBeforeTick2); // Fingerprint delta skip!
    expect(res2.spotlightDealsPushed).toBe(0);
    expect(res2.discordPush?.reason).toBe("all_deduped_or_filtered");
    expect(discordDeliveries).toHaveLength(1);

    // ── Tick 3 (21:02 TST): Fixed-Time Top-5 Summary -> signed Board URL -> real @2x Board PNG ──
    const tick3Time = new Date("2026-12-01T13:02:00.000Z"); // 21:02 TST
    const res3 = await runWatchlistSync(CRON_ENV, tick3Time, { requestSpacingMs: 0, runWatchlist: false });
    expect(res3.summaryDispatch?.slotKey).toBe("2026-12-01T21");
    expect(res3.summaryDispatch?.jobsSent).toBe(1);
    expect(discordDeliveries).toHaveLength(2);
    const boardUrl = discordDeliveries[1].embeds?.[0]?.image?.url ?? "";
    expect(boardUrl).toContain(`${PUBLIC_APP_URL}/api/card/board?d=`);

    // Actually render the signed Board URL through the real Pages Function!
    const boardRes = await boardHandler(makePagesCtx(boardUrl));
    expect(boardRes.status).toBe(200);
    expect(boardRes.headers.get("Content-Type")).toBe("image/png");
    const boardPng = new Uint8Array(await boardRes.arrayBuffer());
    expect(Array.from(boardPng.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(readPngDims(boardPng).width).toBe(920); // @2x board width!
  });
});
