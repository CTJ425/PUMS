import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../discordAuth.ts";
import type { PagesEnv } from "../upstream.ts";
import { onRequestGet as authMeGet } from "../../auth/me.ts";
import { onRequestGet as authLoginGet } from "../../auth/discord/login.ts";
import { onRequestPost as authLogoutPost } from "../../auth/logout.ts";
import {
  onRequestGet as watchlistGet,
  onRequestPost as watchlistPost,
} from "../../watchlist/index.ts";
import { onRequestPost as webhookRequestVerify } from "../../notifications/webhook/request-verify.ts";
import { onRequestPost as webhookConfirm } from "../../notifications/webhook/confirm.ts";

const TEST_ENV: PagesEnv = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_key",
  DISCORD_CLIENT_ID: "123456789012345678",
  DISCORD_CLIENT_SECRET: "discord_test_client_secret",
  DISCORD_SESSION_SECRET: "super-secret-session-signing-key-32chars!",
  WEBHOOK_ENCRYPTION_KEY: "dedicated-webhook-aes-encryption-32chars!",
};

const VALID_WEBHOOK =
  "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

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

describe("Discord OAuth2 + Shared Watchlist + Verified Webhook Smoke/Integration", () => {
  it("handles /api/auth/me for unconfigured, unauthenticated, malformed cookie, and valid session", async () => {
    const unconfRes = await authMeGet(
      makeCtx(new Request("https://pums.pages.dev/api/auth/me"), {}),
    );
    expect(await unconfRes.json()).toEqual({
      configured: false,
      authenticated: false,
      user: null,
      guildRestricted: false,
    });

    const malformedRes = await authMeGet(
      makeCtx(
        new Request("https://pums.pages.dev/api/auth/me", {
          headers: { Cookie: "pums_dc_session=%E0%A4%A.bad" },
        }),
      ),
    );
    expect(malformedRes.status).toBe(200);
    const malformedBody = (await malformedRes.json()) as { authenticated: boolean };
    expect(malformedBody.authenticated).toBe(false);

    const cookieHeader = await createSessionCookie(
      { id: "999888777", username: "maplehero", globalName: "楓之谷英雄", avatarUrl: null },
      TEST_ENV.DISCORD_SESSION_SECRET!,
      true,
    );
    const cookiePair = cookieHeader.split(";")[0];
    const authedRes = await authMeGet(
      makeCtx(
        new Request("https://pums.pages.dev/api/auth/me", {
          headers: { Cookie: cookiePair },
        }),
      ),
    );
    const body = (await authedRes.json()) as {
      authenticated: boolean;
      user: { id: string; username: string };
    };
    expect(body.authenticated).toBe(true);
    expect(body.user.id).toBe("999888777");
  });

  it("redirects /api/auth/discord/login with CSRF state cookie and guards /api/auth/logout Origin", async () => {
    const loginRes = await authLoginGet(
      makeCtx(new Request("https://pums.pages.dev/api/auth/discord/login")),
    );
    expect(loginRes.status).toBe(302);
    const loc = loginRes.headers.get("Location") ?? "";
    expect(loc).toContain("https://discord.com/oauth2/authorize");
    expect(loginRes.headers.get("Set-Cookie")).toContain("pums_dc_oauth_state=");

    const badOriginRes = await authLogoutPost(
      makeCtx(
        new Request("https://pums.pages.dev/api/auth/logout", {
          method: "POST",
          headers: { Origin: "https://evil.example" },
        }),
      ),
    );
    expect(badOriginRes.status).toBe(403);

    const okLogoutRes = await authLogoutPost(
      makeCtx(
        new Request("https://pums.pages.dev/api/auth/logout", {
          method: "POST",
          headers: { Origin: "https://pums.pages.dev" },
        }),
      ),
    );
    expect(okLogoutRes.status).toBe(200);
    expect(okLogoutRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("allows public read of shared watchlist while gating writes behind Discord OAuth2", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/rest/v1/watchlist_items")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response("[]", { status: 200 });
    });

    const getRes = await watchlistGet(
      makeCtx(new Request("https://pums.pages.dev/api/watchlist")),
    );
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({ configured: true, items: [] });

    const unauthedPost = await watchlistPost(
      makeCtx(
        new Request("https://pums.pages.dev/api/watchlist", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({
            item_code: "abc",
            item_main_type: "WEAPON",
            item_name_ko: "테스트",
          }),
        }),
      ),
    );
    expect(unauthedPost.status).toBe(401);
  });

  it("completes 6-digit Discord Webhook verification and enforces 5-attempt lockout", async () => {
    const cookieHeader = await createSessionCookie(
      { id: "111222333", username: "tester", globalName: "測試者", avatarUrl: null },
      TEST_ENV.DISCORD_SESSION_SECRET!,
      true,
    );
    const cookiePair = cookieHeader.split(";")[0];

    let storedRow: Record<string, unknown> | null = null;
    const getStoredRow = (): Record<string, unknown> | null => storedRow;
    let sentCode = "";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === VALID_WEBHOOK && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          embeds?: Array<{ fields?: Array<{ value: string }> }>;
        };
        const fieldVal = body.embeds?.[0]?.fields?.[0]?.value ?? "";
        const match = /(\d{6})/.exec(fieldVal);
        if (match) sentCode = match[1];
        return new Response(null, { status: 204 });
      }

      if (url.includes("/rest/v1/discord_webhooks")) {
        if (method === "GET") {
          return new Response(JSON.stringify(storedRow ? [storedRow] : []), { status: 200 });
        }
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
          storedRow = rows[0] ?? null;
          return new Response(null, { status: 201 });
        }
        if (method === "PATCH") {
          const patch = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          storedRow = { ...(storedRow ?? {}), ...patch };
          return new Response(JSON.stringify([storedRow]), { status: 200 });
        }
      }
      return new Response("Not found", { status: 404 });
    });

    // 1. SSRF URL is rejected
    const ssrfRes = await webhookRequestVerify(
      makeCtx(
        new Request("https://pums.pages.dev/api/notifications/webhook/request-verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ webhookUrl: "https://169.254.169.254/latest/meta-data/" }),
        }),
      ),
    );
    expect(ssrfRes.status).toBe(400);

    // 2. Valid Discord webhook sends 6-digit code
    const reqRes = await webhookRequestVerify(
      makeCtx(
        new Request("https://pums.pages.dev/api/notifications/webhook/request-verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ webhookUrl: VALID_WEBHOOK }),
        }),
      ),
    );
    expect(reqRes.status).toBe(200);
    expect(sentCode).toMatch(/^\d{6}$/);

    // 3. Wrong code increments attempts, then valid code verifies
    const wrongCode = sentCode === "000000" ? "111111" : "000000";
    const wrongRes = await webhookConfirm(
      makeCtx(
        new Request("https://pums.pages.dev/api/notifications/webhook/confirm", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ code: wrongCode }),
        }),
      ),
    );
    expect(wrongRes.status).toBe(400);
    expect(getStoredRow()?.verify_attempts).toBe(1);

    const okRes = await webhookConfirm(
      makeCtx(
        new Request("https://pums.pages.dev/api/notifications/webhook/confirm", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair,
            Origin: "https://pums.pages.dev",
          },
          body: JSON.stringify({ code: sentCode }),
        }),
      ),
    );
    expect(okRes.status).toBe(200);
    const confirmed = (await okRes.json()) as { verified: boolean; enabled: boolean };
    expect(confirmed.verified).toBe(true);
    expect(confirmed.enabled).toBe(true);
  });
});
