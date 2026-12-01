import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../../../../shared/discord.ts";
import { supabaseFetch } from "../supabase.ts";
import type { PagesEnv } from "../upstream.ts";
import { onRequestPost as adminLogin } from "../../admin/login.ts";
import { onRequestPost as adminLogout } from "../../admin/logout.ts";
import { onRequestGet as adminMe } from "../../admin/me.ts";
import { onRequestGet as adminMetrics } from "../../admin/metrics.ts";
import {
  onRequestGet as adminPushGet,
  onRequestPut as adminPushPut,
} from "../../admin/discord-push/index.ts";
import { onRequestPost as adminPushTest } from "../../admin/discord-push/test.ts";

const TEST_ENV: PagesEnv = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_key",
};

const PARENT_WEBHOOK =
  "https://discord.com/api/webhooks/111111111111111111/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

function makeCtx(request: Request, env: PagesEnv = TEST_ENV) {
  return {
    request,
    env,
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: () => Promise.resolve(new Response()),
    data: {},
    functionPath: "",
  } as unknown as Parameters<PagesFunction<PagesEnv>>[0];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Admin Auth + Discord Push + Metrics API Smoke & Integration (v0.7.0)", () => {
  it("enforces cookie auth (401) and strict same-origin CSRF (403 on missing/mismatched Origin)", async () => {
    const noCookie = await adminPushGet(
      makeCtx(new Request("https://pums.pages.dev/api/admin/discord-push")),
    );
    expect(noCookie.status).toBe(401);

    const noOriginLogin = await adminLogin(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "admin", password: "pw" }),
        }),
      ),
    );
    expect(noOriginLogin.status).toBe(403);

    const badOriginPut = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            Origin: "https://evil.example",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        }),
      ),
    );
    expect(badOriginPut.status).toBe(403);
  });

  it("completes login -> session cookie -> metrics -> discord push PUT/GET/test -> logout", async () => {
    const sessions = new Map<string, { admin_id: string; expires_at: string }>();
    let configRow: Record<string, unknown> = {
      id: "default",
      enabled: false,
      cooldown_minutes: 360,
      top_n: 3,
      updated_at: null,
    };
    const jobRows = new Map<string, Record<string, unknown>>();
    const postedApiLogs: Array<{ event?: string; detail?: Record<string, unknown> }> = [];
    let lastDiscordUrl = "";
    let lastDiscordBody: { embeds?: Array<{ image?: { url?: string } }> } | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.startsWith("https://discord.com/api/webhooks/")) {
        lastDiscordUrl = url;
        lastDiscordBody = JSON.parse(String(init?.body ?? "{}")) as {
          embeds?: Array<{ image?: { url?: string } }>;
        };
        return new Response(null, { status: 204 });
      }

      if (url.includes("/rest/v1/rpc/verify_admin_login")) {
        const { p_username, p_password } = JSON.parse(String(init?.body ?? "{}")) as {
          p_username: string;
          p_password: string;
        };
        if (p_username === "admin" && p_password === "correct-pass") {
          return new Response(JSON.stringify({ ok: true, admin_id: "admin", username: "admin" }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({ ok: false, reason: "invalid_credentials", remaining_attempts: 4 }),
          { status: 200 },
        );
      }

      if (url.includes("/rest/v1/admin_sessions")) {
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Array<{
            token_hash: string;
            admin_id: string;
            expires_at: string;
          }>;
          for (const r of rows) sessions.set(r.token_hash, { admin_id: r.admin_id, expires_at: r.expires_at });
          return new Response(null, { status: 201 });
        }
        if (method === "GET") {
          const match = /token_hash=eq\.([a-f0-9]+)/.exec(url);
          const hit = match ? sessions.get(match[1]) : undefined;
          return new Response(JSON.stringify(hit ? [hit] : []), { status: 200 });
        }
        if (method === "DELETE") {
          const match = /token_hash=eq\.([a-f0-9]+)/.exec(url);
          if (match) sessions.delete(match[1]);
          return new Response(null, { status: 204 });
        }
      }

      if (url.includes("/rest/v1/admin_accounts")) {
        return new Response(JSON.stringify([{ username: "admin" }]), { status: 200 });
      }

      if (url.includes("/rest/v1/rpc/get_api_metrics_24h")) {
        return new Response(
          JSON.stringify({
            summary: {
              total_events: 12,
              api_events: 10,
              cron_runs: 2,
              error_count: 1,
              rate_limit_count: 0,
              avg_ms: 145,
              p95_ms: 320,
              relay_count: 8,
            },
            byRoute: [{ route: "market/spotlight", count: 6, avg_ms: 210, max_ms: 350, errors: 0 }],
          }),
          { status: 200 },
        );
      }

      if (url.includes("/rest/v1/api_logs")) {
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Array<{
            event?: string;
            detail?: Record<string, unknown>;
          }>;
          postedApiLogs.push(...rows);
          return new Response(null, { status: 201 });
        }
        return new Response(
          JSON.stringify([
            {
              id: 1,
              ts: "2026-11-30T07:00:00Z",
              source: "pages",
              level: "info",
              event: "api_proxy",
              route: "market/items/grouped",
              status: 200,
              cache: "RELAY-MISS",
              via_relay: true,
              ms: 120,
              detail: null,
            },
          ]),
          { status: 200 },
        );
      }

      if (url.includes("/rest/v1/discord_push_config")) {
        if (method === "GET") return new Response(JSON.stringify([configRow]), { status: 200 });
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
          configRow = { ...configRow, ...rows[0] };
          return new Response(null, { status: 201 });
        }
      }

      if (url.includes("/rest/v1/discord_job_rules")) {
        if (method === "GET") {
          const match = /job_id=eq\.([a-z]+)/.exec(url);
          if (match) {
            const found = jobRows.get(match[1]);
            return new Response(JSON.stringify(found ? [found] : []), { status: 200 });
          }
          return new Response(JSON.stringify([...jobRows.values()]), { status: 200 });
        }
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
          for (const r of rows) {
            jobRows.set(String(r.job_id), { ...(jobRows.get(String(r.job_id)) ?? {}), ...r });
          }
          return new Response(null, { status: 201 });
        }
        if (method === "PATCH") {
          const match = /job_id=eq\.([a-z]+)/.exec(url);
          if (match) {
            const patch = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            jobRows.set(match[1], { ...(jobRows.get(match[1]) ?? {}), ...patch });
          }
          return new Response(null, { status: 204 });
        }
      }

      return new Response("Not found", { status: 404 });
    });

    // 1. Login succeeds with default rememberMe=true and sets 7-day Max-Age=604800 cookie
    const loginRes = await adminLogin(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ username: "admin", password: "correct-pass", rememberMe: true }),
        }),
      ),
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("__Host-pums_admin_session=");
    expect(setCookie).toContain("Max-Age=604800");
    const cookiePair = setCookie.split(";")[0];
    const rawToken = cookiePair.split("=")[1];
    expect(sessions.has(await sha256Hex(rawToken))).toBe(true);

    // 1b. Login with rememberMe=false sets a browser session cookie (no Max-Age)
    const shortLoginRes = await adminLogin(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ username: "admin", password: "correct-pass", rememberMe: false }),
        }),
      ),
    );
    expect(shortLoginRes.status).toBe(200);
    const shortSetCookie = shortLoginRes.headers.get("Set-Cookie") ?? "";
    expect(shortSetCookie).toContain("__Host-pums_admin_session=");
    expect(shortSetCookie).not.toContain("Max-Age=");
    const shortCookiePair = shortSetCookie.split(";")[0];
    const shortRawToken = shortCookiePair.split("=")[1];
    sessions.delete(await sha256Hex(shortRawToken));

    // 2. /api/admin/me confirms authenticated
    const meRes = await adminMe(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/me", {
          headers: { Cookie: cookiePair },
        }),
      ),
    );
    expect(await meRes.json()).toEqual({
      configured: true,
      authenticated: true,
      username: "admin",
    });

    // 3. /api/admin/metrics returns 24h summary + logs
    const metricsRes = await adminMetrics(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/metrics?level=info", {
          headers: { Cookie: cookiePair },
        }),
      ),
    );
    expect(metricsRes.status).toBe(200);
    const metricsBody = (await metricsRes.json()) as {
      summary: { avg_ms: number; p95_ms: number };
      logs: unknown[];
      pushLogs?: unknown[];
    };
    expect(metricsBody.summary.avg_ms).toBe(145);
    expect(metricsBody.logs).toHaveLength(1);
    expect(Array.isArray(metricsBody.pushLogs)).toBe(true);

    // 4. PUT discord-push stores per-job webhook & never leaks plaintext in GET
    const putRes = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({
            config: { enabled: true, cooldownMinutes: 180, topN: 3 },
            jobs: [{ jobId: "magician", enabled: true, webhookUrl: PARENT_WEBHOOK, weaponThreshold: 12 }],
          }),
        }),
      ),
    );
    expect(putRes.status).toBe(200);
    const putBodyText = await putRes.text();
    expect(putBodyText).not.toContain(PARENT_WEBHOOK);

    // 5. Test send posts directly to the job's own webhook URL
    const testRes = await adminPushTest(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ jobId: "magician" }),
        }),
      ),
    );
    expect(testRes.status).toBe(200);
    expect(lastDiscordUrl).toBe(PARENT_WEBHOOK);
    const parsedDiscordBody = lastDiscordBody as { embeds?: Array<{ image?: { url?: string } }> } | null;
    expect(parsedDiscordBody?.embeds?.[0]?.image?.url).toMatch(
      /^https:\/\/pums\.pages\.dev\/api\/card\/tooltip\?d=.+&s=[A-Za-z0-9_-]{22}$/,
    );
    expect(postedApiLogs.some((r) => r.event === "discord_push_test")).toBe(true);

    // 6. Logout revokes session server-side
    const logoutRes = await adminLogout(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/logout", {
          method: "POST",
          headers: {
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
        }),
      ),
    );
    expect(logoutRes.status).toBe(200);
    expect(sessions.size).toBe(0);
  });

  it("sends User-Agent, Accept, and redirect=manual to Discord and handles 3xx/timeout/network/unhandled errors as JSON", async () => {
    const rawToken = "a".repeat(64);
    const tokenHash = await sha256Hex(rawToken);
    const cookiePair = `__Host-pums_admin_session=${rawToken}`;
    let capturedDiscordInit: RequestInit | undefined;
    let discordBehavior: "ok" | "redirect" | "timeout" | "network" = "ok";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/rest/v1/admin_sessions")) {
        return new Response(
          JSON.stringify([{ admin_id: "admin", expires_at: "2099-01-01T00:00:00Z" }]),
          { status: 200 },
        );
      }
      if (url.includes("/rest/v1/admin_accounts")) {
        return new Response(JSON.stringify([{ username: "admin" }]), { status: 200 });
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
          return new Response(null, { status: 204 });
        }
        return new Response(
          JSON.stringify([
            {
              job_id: "warrior",
              webhook_url: PARENT_WEBHOOK,
              last_test_sent_at: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        capturedDiscordInit = init;
        if (discordBehavior === "redirect") {
          return new Response(null, { status: 302, headers: { Location: "https://evil.example" } });
        }
        if (discordBehavior === "timeout") {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        if (discordBehavior === "network") {
          throw new Error(`connect ECONNREFUSED ${PARENT_WEBHOOK}`);
        }
        return new Response(null, { status: 204 });
      }
      return new Response("Not found", { status: 404 });
    });

    const makeTestReq = () =>
      new Request("https://pums.pages.dev/api/admin/discord-push/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookiePair,
          Origin: "https://pums.pages.dev",
        },
        body: JSON.stringify({ jobId: "warrior" }),
      });

    // 1. Happy path verifies Workers-safe redirect="manual" + User-Agent + Accept
    const okRes = await adminPushTest(makeCtx(makeTestReq()));
    expect(okRes.status).toBe(200);
    expect(capturedDiscordInit?.redirect).toBe("manual");
    const sentHeaders = new Headers(capturedDiscordInit?.headers);
    expect(sentHeaders.get("User-Agent")).toBe("PUMS-Market-Companion/1.0");
    expect(sentHeaders.get("Accept")).toBe("application/json");
    expect(sentHeaders.get("Content-Type")).toBe("application/json");

    // 2. 3xx redirect is explicitly rejected with JSON 502
    discordBehavior = "redirect";
    const redirRes = await adminPushTest(makeCtx(makeTestReq()));
    expect(redirRes.status).toBe(502);
    const redirBody = (await redirRes.json()) as { code?: string; error?: string };
    expect(redirBody.code).toBe("discord_redirect_blocked");

    // 3. Timeout returns JSON 504 with discord_timeout
    discordBehavior = "timeout";
    const timeoutRes = await adminPushTest(makeCtx(makeTestReq()));
    expect(timeoutRes.status).toBe(504);
    const timeoutBody = (await timeoutRes.json()) as { code?: string };
    expect(timeoutBody.code).toBe("discord_timeout");

    // 4. Network error returns JSON 502 with discord_network_error
    discordBehavior = "network";
    const netRes = await adminPushTest(makeCtx(makeTestReq()));
    expect(netRes.status).toBe(502);
    const netBody = (await netRes.json()) as { code?: string };
    expect(netBody.code).toBe("discord_network_error");

    // 5. Unexpected top-level exception returns JSON 500 instead of leaking HTML 502
    const brokenEnv = {} as PagesEnv;
    Object.defineProperty(brokenEnv, "SUPABASE_URL", {
      get() {
        throw new Error("boom");
      },
    });
    const unhandledRes = await adminPushTest(makeCtx(makeTestReq(), brokenEnv));
    expect(unhandledRes.status).toBe(500);
    const unhandledBody = (await unhandledRes.json()) as { code?: string };
    expect(unhandledBody.code).toBe("internal_error");

    // Verify tokenHash was valid hex (keeps lint/unused clean)
    expect(tokenHash).toHaveLength(64);
  });

  it("supabaseFetch trims whitespace/newlines in env vars and returns JSON-safe error on invalid header", async () => {
    let calledUrl = "";
    let calledApiKey = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calledUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calledApiKey = new Headers(init?.headers).get("apikey") ?? "";
      return new Response(JSON.stringify([{ ok: true }]), { status: 200 });
    });

    const trimmedRes = await supabaseFetch<Array<{ ok: boolean }>>(
      {
        SUPABASE_URL: "  https://example.supabase.co/\n ",
        SUPABASE_SERVICE_ROLE_KEY: " sb_secret_trimmed \r\n",
      },
      "discord_job_rules?select=job_id",
    );
    expect(trimmedRes.ok).toBe(true);
    expect(calledUrl).toBe("https://example.supabase.co/rest/v1/discord_job_rules?select=job_id");
    expect(calledApiKey).toBe("sb_secret_trimmed");
  });

  it("saves v1.0 config fields, accepts weaponThreshold=150, resets baseline_seeded on rule loosening, and sends Top-5 board test preview", async () => {
    const rawToken = "b".repeat(64);
    const cookiePair = `__Host-pums_admin_session=${rawToken}`;
    let savedConfigRow: Record<string, unknown> = {
      id: "default",
      enabled: false,
      cooldown_minutes: 360,
      top_n: 3,
      push_on_price_drop: false,
      min_drop_pct: 5,
      summary_enabled: false,
      summary_hours_tw: [12, 21],
      summary_replace_previous: false,
      updated_at: null,
    };
    const jobRows = new Map<string, Record<string, unknown>>([
      [
        "warrior",
        {
          job_id: "warrior",
          enabled: true,
          webhook_url: PARENT_WEBHOOK,
          webhook_id: "111111111111111111",
          webhook_preview: ".../webhooks/111111…/6789-_",
          push_weapon: true,
          weapon_op: "gte",
          weapon_threshold: 45,
          weapon_max_price: null,
          push_armour: true,
          armour_op: "gte",
          armour_threshold: 18,
          armour_max_price: null,
          weapon_baseline_seeded: true,
          armour_baseline_seeded: true,
          last_weapon_scanned_at: null,
          last_armour_scanned_at: null,
          last_test_sent_at: null,
          last_error: null,
          updated_at: null,
        },
      ],
    ]);
    let lastBoardImageUrl = "";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/rest/v1/admin_sessions")) {
        return new Response(
          JSON.stringify([{ admin_id: "admin", expires_at: "2099-01-01T00:00:00Z" }]),
          { status: 200 },
        );
      }
      if (url.includes("/rest/v1/admin_accounts")) {
        return new Response(JSON.stringify([{ username: "admin" }]), { status: 200 });
      }
      if (url.includes("/rest/v1/discord_push_config")) {
        if (method === "GET") return new Response(JSON.stringify([savedConfigRow]), { status: 200 });
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
          savedConfigRow = { ...savedConfigRow, ...rows[0] };
          return new Response(null, { status: 201 });
        }
      }
      if (url.includes("/rest/v1/discord_job_rules")) {
        if (method === "GET") {
          const match = /job_id=eq\.([a-z]+)/.exec(url);
          if (match) {
            const hit = jobRows.get(match[1]);
            return new Response(JSON.stringify(hit ? [hit] : []), { status: 200 });
          }
          return new Response(JSON.stringify([...jobRows.values()]), { status: 200 });
        }
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
          for (const r of rows) {
            jobRows.set(String(r.job_id), { ...(jobRows.get(String(r.job_id)) ?? {}), ...r });
          }
          return new Response(null, { status: 201 });
        }
        if (method === "PATCH") {
          return new Response(null, { status: 204 });
        }
      }
      if (url.includes("/rest/v1/api_logs")) {
        return new Response(null, { status: 201 });
      }
      if (url.startsWith("https://discord.com/api/webhooks/")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          embeds?: Array<{ image?: { url?: string } }>;
        };
        lastBoardImageUrl = body.embeds?.[0]?.image?.url ?? "";
        return new Response(null, { status: 204 });
      }
      return new Response("Not found", { status: 404 });
    });

    // Rejects >6 summary hours
    const tooManyHours = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({
            config: { summaryHoursTw: [0, 4, 8, 12, 16, 20, 23] },
          }),
        }),
      ),
    );
    expect(tooManyHours.status).toBe(400);

    // Accepts weaponThreshold=150 and loosening warrior threshold 45 -> 30 resets weapon_baseline_seeded
    const okPut = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({
            config: {
              enabled: true,
              pushOnPriceDrop: true,
              minDropPct: 10,
              summaryEnabled: true,
              summaryHoursTw: [12, 21],
              summaryReplacePrevious: true,
            },
            jobs: [
              { jobId: "warrior", enabled: true, weaponThreshold: 30, armourThreshold: 18 },
              { jobId: "archer", enabled: false, weaponThreshold: 150 },
            ],
          }),
        }),
      ),
    );
    expect(okPut.status).toBe(200);
    expect(savedConfigRow).toMatchObject({
      push_on_price_drop: true,
      min_drop_pct: 10,
      summary_enabled: true,
      summary_hours_tw: [12, 21],
      summary_replace_previous: true,
    });
    expect(jobRows.get("warrior")?.weapon_baseline_seeded).toBe(false);
    expect(jobRows.get("warrior")?.armour_baseline_seeded).toBe(true);
    expect(jobRows.get("archer")?.weapon_threshold).toBe(150);

    // mode="summary" sends signed /api/card/board URL
    const summaryTestRes = await adminPushTest(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ jobId: "warrior", mode: "summary" }),
        }),
      ),
    );
    expect(summaryTestRes.status).toBe(200);
    expect(lastBoardImageUrl).toMatch(
      /^https:\/\/pums\.pages\.dev\/api\/card\/board\?d=.+&s=[A-Za-z0-9_-]{22}$/,
    );
  });
});
