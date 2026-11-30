import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../../../../shared/discord.ts";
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
      default_webhook_url: null,
      default_webhook_preview: null,
      enabled: false,
      cooldown_minutes: 360,
      top_n: 3,
      updated_at: null,
    };
    const jobRows = new Map<string, Record<string, unknown>>();
    let lastDiscordUrl = "";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.startsWith("https://discord.com/api/webhooks/")) {
        lastDiscordUrl = url;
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
    };
    expect(metricsBody.summary.avg_ms).toBe(145);
    expect(metricsBody.logs).toHaveLength(1);

    // 4. PUT discord-push stores webhook & never leaks plaintext in GET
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
            config: { enabled: true, defaultWebhookUrl: PARENT_WEBHOOK, cooldownMinutes: 180, topN: 3 },
            jobs: [{ jobId: "magician", enabled: true, threadId: "987654321098765432", weaponThreshold: 12 }],
          }),
        }),
      ),
    );
    expect(putRes.status).toBe(200);
    const putBodyText = await putRes.text();
    expect(putBodyText).not.toContain(PARENT_WEBHOOK);

    // 5. Test send appends ?thread_id=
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
    expect(lastDiscordUrl).toBe(`${PARENT_WEBHOOK}?thread_id=987654321098765432`);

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
});
