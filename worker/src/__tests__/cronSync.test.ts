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
      if (url.includes("/rest/v1/discord_push_history") && (method === "POST" || method === "PATCH" || method === "DELETE")) {
        return new Response(null, { status: 201 });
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

  // ── Phase 4 TDD Tests (Full-Market Delta Sweep & Strict Zero-Duplicate) ──

  it("paginates /items/grouped via nextCursor and scans exact rule threshold without superset dilution", async () => {
    const groupedUrls: string[] = [];
    const PAGE2_ITEM = {
      ...WARRIOR_WEAPON_ITEM,
      itemCode: "1402099",
      itemName: "페이지2대검",
      minPrice: 90_000_000,
      itemOption: {
        g1: "3",
        g2: '__json__:{"1":{"go":{"c1":22}},"2":{"go":{"c1":22}},"3":{"gr":{"b1":6}}}',
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3, push_on_price_drop: false }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([
          makeWarriorRule({
            weapon_threshold: 42,
            weapon_baseline_seeded: true,
          }),
        ]);
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        groupedUrls.push(url);
        if (!url.includes("cursor=")) {
          return jsonRes({
            code: "SUCCESS",
            data: { items: [], hasNext: true, nextCursor: "cursor-page-2" },
          });
        }
        return jsonRes({
          code: "SUCCESS",
          data: { items: [PAGE2_ITEM], hasNext: false, nextCursor: null },
        });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [PAGE2_ITEM], hasNext: false } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "POST") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/discord_push_history") && (method === "POST" || method === "PATCH")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        return jsonRes([]);
      }
      if (url.includes("/gameinfo/name-locale.json")) {
        return jsonRes({ "1": { ko: "페이지2대검", zhTw: "第二頁大劍" } });
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: false });

    // Must have paginated with cursor-page-2 and scanned exact threshold 42 (not diluted 28)
    expect(groupedUrls.some((u) => u.includes("cursor=cursor-page-2"))).toBe(true);
    expect(groupedUrls.every((u) => u.includes("42"))).toBe(true);
    expect(summary.spotlight?.scopeKey).toBe("warrior:weapon:gte:42");
    expect(summary.spotlightDealsPushed).toBe(1);
    expect(summary.discordPush?.pushedItems?.[0].name).toBe("第二頁大劍");
  });

  it("skips /items/grouped/options completely when base_fingerprints match cached fp (< 6h)", async () => {
    let optionsCalled = 0;
    const baseKey = "Weapon:TwohandedSword:1402001";
    const cachedFp = "50000000:60000000:2:";
    const cachedVariantId = canonicalizeItemKey(
      WARRIOR_WEAPON_ITEM.itemMainType,
      WARRIOR_WEAPON_ITEM.itemSubType,
      WARRIOR_WEAPON_ITEM.itemCode,
      WARRIOR_WEAPON_ITEM.itemOption,
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3, push_on_price_drop: false }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule({ weapon_baseline_seeded: true })]);
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "GET") {
        return jsonRes([
          {
            scope_key: "warrior:weapon:gte:28",
            sweep_complete: true,
            dirty_remaining: 0,
            fetched_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
            base_fingerprints: {
              [baseKey]: {
                fp: cachedFp,
                updatedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
                variants: [
                  {
                    variantId: cachedVariantId,
                    itemCode: "1402001",
                    mainType: "Weapon",
                    subType: "TwohandedSword",
                    nameKo: "테스트대검",
                    jobs: ["Warrior"],
                    minPrice: 50_000_000,
                    maxPrice: 60_000_000,
                    onSaleCount: 2,
                    hasMoreListings: false,
                    extra: WARRIOR_WEAPON_ITEM.itemOption,
                    grade: 3,
                    gradeLabel: "傳說",
                    potentials: ["物攻 +15", "物攻 +15"],
                    metricLabel: "物攻 +30",
                    metricValue: 30,
                    numericMetric: 30,
                    matchedStat: "attack",
                    matchedStats: ["attack"],
                    ruleSummary: "物攻 ≥ 28",
                  },
                ],
              },
            },
          },
        ]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM], hasNext: false } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        optionsCalled += 1;
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM], hasNext: false } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "POST") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([
          {
            variant_id: cachedVariantId,
            last_pushed_price: 50_000_000,
            last_pushed_at: new Date(NOW.getTime() - 3600_000).toISOString(),
          },
        ]);
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: false });
    expect(optionsCalled).toBe(0);
    expect(summary.spotlight?.matches).toBe(1);
    expect(summary.discordPush?.reason).toBe("all_deduped_or_filtered");
  });

  it("queries /items/grouped/options per option for Pirate multi-option armour instead of omitting option", async () => {
    const optionUrls: string[] = [];
    const PIRATE_ARMOUR = {
      itemCode: "1002001",
      itemMainType: "Armor",
      itemSubType: "Cap",
      itemName: "해적모자",
      itemRequirement: { jobs: ["Pirate"] },
      minPrice: 30_000_000,
      maxPrice: 40_000_000,
      onSaleCount: 1,
      itemOption: {
        g1: "3",
        g2: '__json__:{"1":{"gr":{"b1":9}},"2":{"gr":{"b1":6}},"3":{"gr":{"b2":6}}}',
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3, push_on_price_drop: false }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([
          makeWarriorRule({
            job_id: "pirate",
            push_weapon: false,
            push_armour: true,
            armour_op: "gte",
            armour_threshold: 15,
            armour_baseline_seeded: true,
          }),
        ]);
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [PIRATE_ARMOUR], hasNext: false } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        optionUrls.push(url);
        return jsonRes({ code: "SUCCESS", data: { items: [PIRATE_ARMOUR], hasNext: false } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "POST") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/discord_push_history") && (method === "POST" || method === "PATCH")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        return jsonRes([]);
      }
      if (url.includes("/gameinfo/name-locale.json")) {
        return jsonRes({ "1": { ko: "해적모자", zhTw: "海盜帽" } });
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: false });

    expect(optionUrls.length).toBeGreaterThanOrEqual(2);
    expect(optionUrls.every((u) => u.includes("option="))).toBe(true);
  });

  it("uses Claim-Before-Send (POST sending -> Discord -> PATCH sent) and rolls back on Discord 429", async () => {
    const timeline: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 3, push_on_price_drop: false }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule({ weapon_baseline_seeded: true })]);
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM], hasNext: false } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        return jsonRes({ code: "SUCCESS", data: { items: [WARRIOR_WEAPON_ITEM], hasNext: false } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "POST") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "POST") {
        const rows = JSON.parse(init!.body as string) as Array<{ claim_state?: string }>;
        timeline.push(`claim:${rows[0]?.claim_state ?? "none"}`);
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "DELETE") {
        timeline.push("rollback:delete");
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        return jsonRes([]);
      }
      if (url.includes("/gameinfo/name-locale.json")) {
        return jsonRes({});
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        timeline.push("discord:429");
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "10" } });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: false });
    expect(summary.discordPush?.reason).toBe("discord_error");
    expect(timeline).toEqual(["claim:sending", "discord:429", "rollback:delete"]);
  });

  it("performs baseline seeding when weapon_baseline_seeded is false: seeds all qualified variants and pushes at most top_n", async () => {
    const seededRows: Array<Record<string, unknown>> = [];
    let rulePatchBody: Record<string, unknown> | null = null;
    const FIVE_ITEMS = Array.from({ length: 5 }, (_, i) => ({
      ...WARRIOR_WEAPON_ITEM,
      itemCode: String(1402001 + i),
      itemName: `테스트대검${i + 1}`,
      minPrice: (i + 1) * 10_000_000,
    }));

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/marketplace/status")) {
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        return jsonRes([{ id: "default", enabled: true, cooldown_minutes: 360, top_n: 2, push_on_price_drop: false }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule({ weapon_baseline_seeded: false })]);
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/api/marketplace/items/grouped?")) {
        return jsonRes({ code: "SUCCESS", data: { items: FIVE_ITEMS, hasNext: false } });
      }
      if (url.includes("/api/marketplace/items/grouped/options?")) {
        const code = new URL(url).searchParams.get("itemCode");
        const matched = FIVE_ITEMS.filter((it) => it.itemCode === code);
        return jsonRes({ code: "SUCCESS", data: { items: matched, hasNext: false } });
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "POST") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "GET") {
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "POST") {
        const rows = JSON.parse(init!.body as string) as Array<Record<string, unknown>>;
        seededRows.push(...rows);
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/discord_push_history") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        return jsonRes([]);
      }
      if (url.includes("/gameinfo/name-locale.json")) {
        return jsonRes({});
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        rulePatchBody = JSON.parse(init!.body as string) as Record<string, unknown>;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, NOW, { requestSpacingMs: 0, runWatchlist: false });
    expect(summary.spotlightDealsPushed).toBe(2);
    // All 5 variants should have been written to discord_push_history (2 claimed + 3 baseline seeded, or 5 total unique)
    const uniqueVariantIds = new Set(seededRows.map((r) => String(r.variant_id)));
    expect(uniqueVariantIds.size).toBe(5);
    expect(rulePatchBody).toMatchObject({ weapon_baseline_seeded: true });
  });

  // ── Phase 5 TDD Tests (Fixed-Time Top-5 Summary Engine) ──

  it("dispatches fixed-time Top-5 Summary with ZERO upstream rebirth-maple.com calls, atomic slot watermark, and signed /api/card/board URL", async () => {
    // 2026-12-01 13:04:00 UTC === 2026-12-01 21:04:00 TST (within [21:00, 21:20) window!)
    const SUMMARY_NOW = new Date("2026-12-01T13:04:00.000Z");
    const upstreamCalls: string[] = [];
    const discordPosts: Array<{ url: string; body: Record<string, unknown> }> = [];
    let historyMutated = false;
    let deletedMsgUrl: string | null = null;
    let configPatchedSlot: string | null = null;

    const variantId = canonicalizeItemKey(
      WARRIOR_WEAPON_ITEM.itemMainType,
      WARRIOR_WEAPON_ITEM.itemSubType,
      WARRIOR_WEAPON_ITEM.itemCode,
      WARRIOR_WEAPON_ITEM.itemOption,
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url.includes("rebirth-maple.com")) {
        upstreamCalls.push(url);
        return jsonRes({ code: "SUCCESS", data: { closed: false } });
      }
      if (url.includes("/rest/v1/discord_push_config") && method === "GET") {
        return jsonRes([
          {
            id: "default",
            enabled: true,
            cooldown_minutes: 360,
            top_n: 3,
            summary_enabled: true,
            summary_hours_tw: [12, 21],
            summary_replace_previous: true,
            last_summary_slot_key: "2026-12-01T12",
          },
        ]);
      }
      if (url.includes("/rest/v1/discord_push_config") && method === "PATCH") {
        const body = JSON.parse(init!.body as string) as { last_summary_slot_key: string };
        configPatchedSlot = body.last_summary_slot_key;
        return jsonRes([{ id: "default", last_summary_slot_key: body.last_summary_slot_key }]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([
          makeWarriorRule({
            last_summary_message_ids: { combined: "999888777" },
            last_summary_top5: { weapon: { [variantId]: 60_000_000 } },
          }),
        ]);
      }
      if (url.includes("/rest/v1/spotlight_snapshots") && method === "GET") {
        return jsonRes([
          {
            scope_key: "warrior:weapon:gte:28",
            fetched_at: new Date(SUMMARY_NOW.getTime() - 3 * 60_000).toISOString(),
            payload: {
              job: "warrior",
              slot: "weapon",
              statOp: "gte",
              statPct: 28,
              fetchedAt: new Date(SUMMARY_NOW.getTime() - 3 * 60_000).toISOString(),
              totalMatches: 1,
              truncated: false,
              candidatesScanned: 1,
              variants: [
                {
                  variantId,
                  itemCode: "1402001",
                  mainType: "Weapon",
                  subType: "TwohandedSword",
                  nameKo: "테스트대검",
                  jobs: ["Warrior"],
                  minPrice: 50_000_000,
                  maxPrice: 60_000_000,
                  onSaleCount: 2,
                  hasMoreListings: false,
                  extra: WARRIOR_WEAPON_ITEM.itemOption,
                  grade: 3,
                  gradeLabel: "傳說",
                  potentials: ["物攻 +15", "物攻 +15"],
                  metricLabel: "物攻 +30",
                  metricValue: 30,
                  numericMetric: 30,
                  matchedStat: "attack",
                  matchedStats: ["attack"],
                  ruleSummary: "物攻 ≥ 28",
                },
              ],
            },
          },
        ]);
      }
      if (url.includes("/rest/v1/benchmark_cache")) {
        return jsonRes([{ canonical_key: variantId, avg_price_30d: 75_000_000 }]);
      }
      if (url.includes("/api/dict/name-locale")) {
        return jsonRes({ "1": { ko: "테스트대검", zhTw: "測試大劍" } });
      }
      if (url.includes("/rest/v1/discord_push_history")) {
        historyMutated = true;
        return new Response(null, { status: 201 });
      }
      if (url.startsWith("https://discord.com/api/webhooks/") && method === "POST") {
        discordPosts.push({ url, body: JSON.parse(init!.body as string) as Record<string, unknown> });
        return jsonRes({ id: "111222333" }, 200);
      }
      if (url.startsWith("https://discord.com/api/webhooks/") && method === "DELETE") {
        deletedMsgUrl = url;
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(
      { ...ENV, PUBLIC_APP_URL: "https://pums.ctj425.com" },
      SUMMARY_NOW,
      { requestSpacingMs: 0, runWatchlist: true },
    );

    expect(upstreamCalls).toHaveLength(0);
    expect(historyMutated).toBe(false);
    expect(configPatchedSlot).toBe("2026-12-01T21");
    expect(summary.summaryDispatch?.slotKey).toBe("2026-12-01T21");
    expect(summary.summaryDispatch?.jobsSent).toBe(1);
    expect(discordPosts).toHaveLength(1);
    expect(discordPosts[0].url).toContain("?wait=true");
    const embeds = discordPosts[0].body.embeds as Array<{ image?: { url: string } }>;
    expect(embeds[0].image?.url).toContain("https://pums.ctj425.com/api/card/board?d=");
    expect(deletedMsgUrl).toContain("/messages/999888777");
  });

  it("skips duplicate summary dispatch when atomic PATCH returns 0 rows (already claimed by another tick)", async () => {
    const SUMMARY_NOW = new Date("2026-12-01T13:04:00.000Z");
    let discordPosted = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/rest/v1/discord_push_config") && method === "GET") {
        return jsonRes([
          {
            id: "default",
            enabled: true,
            cooldown_minutes: 360,
            top_n: 3,
            summary_enabled: true,
            summary_hours_tw: [12, 21],
            last_summary_slot_key: "2026-12-01T12",
          },
        ]);
      }
      if (url.includes("/rest/v1/discord_push_config") && method === "PATCH") {
        // Atomic watermark already claimed by another concurrent tick -> 0 rows returned!
        return jsonRes([]);
      }
      if (url.includes("/rest/v1/discord_job_rules") && method === "GET") {
        return jsonRes([makeWarriorRule()]);
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        discordPosted = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runWatchlistSync(ENV, SUMMARY_NOW, { requestSpacingMs: 0, runWatchlist: false });
    expect(discordPosted).toBe(false);
    expect(summary.summaryDispatch?.skipped).toBe("already_claimed");
  });
});
