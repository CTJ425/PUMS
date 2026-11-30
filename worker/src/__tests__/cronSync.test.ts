import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { canonicalizeItemKey } from "../../../shared/itemKey.ts";
import workerDefault, {
  runWatchlistSync,
  resolveCronLogLevel,
  resetLocaleCacheForTests,
  type CronEnv,
} from "../index.ts";

const ENV: CronEnv = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_key",
};

const NOW = new Date("2026-11-30T10:15:00.000Z");

const WARRIOR_WEAPON_ITEM = {
  itemCode: "1402001",
  itemMainType: "Weapon",
  itemSubType: "TwohandedSword",
  itemName: "테스트대검",
  itemRequirement: { jobs: ["Warrior"] },
  minPrice: 50_000_000,
  maxPrice: 60_000_000,
  onSaleCount: 2,
  itemOption: {
    g1: "3",
    g2: '__json__:{"1":{"go":{"c1":15}},"2":{"go":{"c1":15}},"3":{"gr":{"b1":6}}}',
  },
};

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeWarriorRule(overrides: Record<string, unknown> = {}) {
  return {
    job_id: "warrior",
    enabled: true,
    webhook_url:
      "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_abcde",
    push_weapon: true,
    weapon_op: "gte",
    weapon_threshold: 28,
    weapon_max_price: null,
    push_armour: false,
    armour_op: "gte",
    armour_threshold: 15,
    armour_max_price: null,
    last_weapon_scanned_at: null,
    last_armour_scanned_at: null,
    ...overrides,
  };
}

describe("Cron Worker runWatchlistSync & Discord Spotlight Push (TDD)", () => {
  beforeEach(() => {
    resetLocaleCacheForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("falls back to prewarm with reason global_disabled when config.enabled is false", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: false, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(summary.spotlightDealsPushed).toBe(0);
    expect(summary.discordPush).toEqual({ reason: "global_disabled" });
    expect(resolveCronLogLevel(summary)).toBe("info");
  });

  it("falls back to prewarm with reason no_eligible_job when webhook_url is whitespace-only", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        return jsonRes([makeWarriorRule({ webhook_url: "   " })]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(summary.discordPush).toEqual({ reason: "no_eligible_job" });
    expect(resolveCronLogLevel(summary)).toBe("info");
  });

  it("records config_read_error / rules_read_error with HTTP status and escalates log level to warn", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes({ message: "db error" }, 500);
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(summary.discordPush).toEqual({
      reason: "config_read_error",
      error: "http_500",
    });
    expect(resolveCronLogLevel(summary)).toBe("warn");
  });

  it("pushes deals to Discord, queries benchmark_cache by canonical_key, and updates history + rule", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        expect(url).toContain("select=canonical_key,avg_price_30d");
        expect(url).toContain("canonical_key=in.");
        expect(url).not.toContain("item_key");
        const canonicalKey = canonicalizeItemKey(
          WARRIOR_WEAPON_ITEM.itemMainType,
          WARRIOR_WEAPON_ITEM.itemSubType,
          WARRIOR_WEAPON_ITEM.itemCode,
          WARRIOR_WEAPON_ITEM.itemOption,
        );
        return jsonRes([{ canonical_key: canonicalKey, avg_price_30d: 80_000_000 }]);
      }
      if (url.includes("/gameinfo/name-locale.json")) {
        return jsonRes({ "1": { ko: "테스트대검", zhTw: "測試大劍" } });
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "POST") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });

    expect(summary.spotlightDealsPushed).toBe(1);
    expect(summary.discordPush).toEqual({
      reason: "pushed",
      jobId: "warrior",
      slot: "weapon",
      candidates: 1,
      pushedItems: [{ name: "測試大劍", price: 50_000_000, reason: "new" }],
    });
    expect(resolveCronLogLevel(summary)).toBe("info");

    const discordCall = calls.find((c) => c.url.startsWith("https://discord.com/api/webhooks/"));
    expect(discordCall).toBeDefined();
    const discordPayload = JSON.parse(discordCall!.body!) as {
      embeds: Array<{ title: string; fields: Array<{ name: string; value: string }> }>;
    };
    expect(discordPayload.embeds[0].title).toContain("測試大劍");
    const avgField = discordPayload.embeds[0].fields.find((f) => f.name === "30 日均價比對");
    expect(avgField?.value).toContain("低於均價");

    const rulePatch = calls.find(
      (c) => c.url.includes("/rest/v1/discord_job_rules") && c.method === "PATCH",
    );
    expect(rulePatch).toBeDefined();
    expect(JSON.parse(rulePatch!.body!)).toMatchObject({
      last_weapon_scanned_at: NOW.toISOString(),
      last_error: null,
    });
  });

  it("aborts Discord POST when discord_push_history read fails (prevents duplicate spam)", async () => {
    let discordPosted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history")) {
        return jsonRes({ message: "history unavailable" }, 500);
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        discordPosted = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(discordPosted).toBe(false);
    expect(summary.spotlightDealsPushed).toBe(0);
    expect(summary.discordPush).toEqual({
      reason: "history_read_error",
      jobId: "warrior",
      slot: "weapon",
      error: "http_500",
    });
    expect(resolveCronLogLevel(summary)).toBe("warn");
  });

  it("reports all_deduped_or_filtered when variants exist but all are within cooldown", async () => {
    let discordPosted = false;
    let rulePatched = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        const variantId = canonicalizeItemKey(
          WARRIOR_WEAPON_ITEM.itemMainType,
          WARRIOR_WEAPON_ITEM.itemSubType,
          WARRIOR_WEAPON_ITEM.itemCode,
          WARRIOR_WEAPON_ITEM.itemOption,
        );
        return jsonRes([
          {
            variant_id: variantId,
            last_pushed_price: 50_000_000,
            last_pushed_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
          },
        ]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        rulePatched = true;
        return new Response(null, { status: 204 });
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        discordPosted = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(discordPosted).toBe(false);
    expect(rulePatched).toBe(true);
    expect(summary.discordPush).toEqual({
      reason: "all_deduped_or_filtered",
      jobId: "warrior",
      slot: "weapon",
      candidates: 0,
    });
    expect(resolveCronLogLevel(summary)).toBe("info");
  });

  it("flags invalid_webhook and persists last_error when webhook URL is not a valid Discord URL", async () => {
    let rulePatchBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule({ webhook_url: "https://example.com/not-discord" })]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        rulePatchBody = JSON.parse(init!.body as string) as Record<string, unknown>;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(summary.discordPush).toEqual({
      reason: "invalid_webhook",
      jobId: "warrior",
      slot: "weapon",
      candidates: 1,
      error: "webhook_invalid",
    });
    expect(rulePatchBody).toMatchObject({ last_error: "webhook_invalid" });
    expect(resolveCronLogLevel(summary)).toBe("warn");
  });

  it("handles Discord 404/10015 by disabling job and logging discord_error as warn", async () => {
    let rulePatchBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        return jsonRes([]);
      }
      if (url.includes("/gameinfo/name-locale.json")) {
        return jsonRes({});
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        return jsonRes({ message: "Unknown Webhook", code: 10015 }, 404);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        rulePatchBody = JSON.parse(init!.body as string) as Record<string, unknown>;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(summary.spotlightDealsPushed).toBe(0);
    expect(summary.discordPush).toEqual({
      reason: "discord_error",
      jobId: "warrior",
      slot: "weapon",
      candidates: 1,
      error: "webhook_invalid",
    });
    expect(rulePatchBody).toMatchObject({
      last_error: "webhook_invalid",
      enabled: false,
    });
    expect(resolveCronLogLevel(summary)).toBe("warn");
  });

  it("reports watchlist_rate_limited as warn when watchlist polling hits 429", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([
          {
            id: "wl-1",
            item_key: "Weapon::1402001",
            item_code: "1402001",
            item_main_type: "Weapon",
            item_sub_type: null,
            extra_filter: null,
            target_price: 1000,
            last_alerted_at: null,
            last_alerted_price: null,
          },
        ]);
      }
      if (url.includes("/api/marketplace/items/itemOption?")) {
        return jsonRes({ code: "RATE_LIMITED" }, 429);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: true });
    expect(summary.discordPush).toEqual({
      reason: "watchlist_rate_limited",
      jobId: "warrior",
      slot: "weapon",
    });
    expect(resolveCronLogLevel(summary)).toBe("warn");
  });

  it("persists warn level and discordPush detail via default.scheduled()", async () => {
    let loggedPayload: Array<{ level: string; detail: Record<string, unknown> }> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes({ message: "db error" }, 500);
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/api_logs")) {
        loggedPayload = JSON.parse(init!.body as string) as Array<{
          level: string;
          detail: Record<string, unknown>;
        }>;
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const tasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => {
        tasks.push(p);
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    await workerDefault.scheduled({} as ScheduledEvent, ENV, ctx);
    await Promise.all(tasks);

    expect(loggedPayload).not.toBeNull();
    expect(loggedPayload![0].level).toBe("warn");
    expect(loggedPayload![0].detail.discordPush).toEqual({
      reason: "config_read_error",
      error: "http_500",
    });
  });

  it("logs safe host, keyKind, and body without exposing the secret when persistCronLog gets 401", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: false, cooldown_minutes: 360, top_n: 3 }]);
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/watchlist_items")) {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [] } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/api_logs")) {
        return jsonRes({ message: "Invalid API key" }, 401);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const tasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => {
        tasks.push(p);
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    await workerDefault.scheduled({} as ScheduledEvent, ENV, ctx);
    await Promise.all(tasks);

    const warnLine = warnSpy.mock.calls.map((c) => String(c[0])).find((s) => s.includes("persistCronLog failed"));
    expect(warnLine).toBeDefined();
    expect(warnLine).toContain("status=401");
    expect(warnLine).toContain("host=example.supabase.co");
    expect(warnLine).toContain("keyKind=sb_secret");
    expect(warnLine).toContain("Invalid API key");
    expect(warnLine).not.toContain(ENV.SUPABASE_SERVICE_ROLE_KEY);
  });
});
