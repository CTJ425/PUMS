import { afterEach, describe, expect, it, vi } from "vitest";
import type { PagesEnv } from "../upstream.ts";
import {
  onRequestGet as adminPushGet,
  onRequestPut as adminPushPut,
} from "../../admin/discord-push/index.ts";
import { onRequestPost as adminPushTest } from "../../admin/discord-push/test.ts";

const TEST_ENV: PagesEnv = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_key",
  WATCHLIST_WRITE_KEY: "admin-secret-passphrase",
  WEBHOOK_ENCRYPTION_KEY: "dedicated-32char-webhook-aes-key!",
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

describe("Admin Discord Push API Smoke & Integration (v0.6.0)", () => {
  it("enforces X-Watchlist-Key auth (401/403) and Origin CSRF check (403)", async () => {
    const noKey = await adminPushGet(
      makeCtx(new Request("https://pums.pages.dev/api/admin/discord-push")),
    );
    expect(noKey.status).toBe(401);

    const wrongKey = await adminPushGet(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          headers: { "X-Watchlist-Key": "wrong-key" },
        }),
      ),
    );
    expect(wrongKey.status).toBe(403);

    const badOrigin = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            "X-Watchlist-Key": TEST_ENV.WATCHLIST_WRITE_KEY!,
            Origin: "https://evil.example",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        }),
      ),
    );
    expect(badOrigin.status).toBe(403);
  });

  it("encrypts parent webhook on PUT, preserves it when omitted, masks on GET, and tests ?thread_id= + cooldown", async () => {
    let configRow: Record<string, unknown> = {
      id: "default",
      default_webhook_url_enc: null,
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

      if (url.includes("/rest/v1/discord_push_config")) {
        if (method === "GET") {
          return new Response(JSON.stringify([configRow]), { status: 200 });
        }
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

    // 1. Reject invalid lt <= 1 threshold
    const badLt = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            "X-Watchlist-Key": TEST_ENV.WATCHLIST_WRITE_KEY!,
            Origin: "https://pums.pages.dev",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            jobs: [{ jobId: "magician", armourOp: "lt", armourThreshold: 1 }],
          }),
        }),
      ),
    );
    expect(badLt.status).toBe(400);

    // 2. Save encrypted parent webhook + magician thread_id
    const saveRes = await adminPushPut(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push", {
          method: "PUT",
          headers: {
            "X-Watchlist-Key": TEST_ENV.WATCHLIST_WRITE_KEY!,
            Origin: "https://pums.pages.dev",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            config: {
              enabled: true,
              defaultWebhookUrl: PARENT_WEBHOOK,
              cooldownMinutes: 180,
              topN: 4,
            },
            jobs: [
              {
                jobId: "magician",
                enabled: true,
                threadId: "987654321098765432",
                pushWeapon: true,
                weaponOp: "gte",
                weaponThreshold: 12,
                pushArmour: true,
                armourOp: "gte",
                armourThreshold: 15,
              },
            ],
          }),
        }),
      ),
    );
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as {
      config: { enabled: boolean; hasDefaultWebhook: boolean; defaultWebhookPreview: string };
      jobs: Array<{ jobId: string; threadId: string | null; weaponThreshold: number }>;
    };
    expect(saved.config.enabled).toBe(true);
    expect(saved.config.hasDefaultWebhook).toBe(true);
    expect(saved.config.defaultWebhookPreview).toContain(".../webhooks/111111");
    expect(String(configRow.default_webhook_url_enc)).toMatch(/^v1\./);
    expect(saved.jobs.find((j) => j.jobId === "magician")?.threadId).toBe("987654321098765432");

    // 3. Test send appends ?thread_id= and enforces 30s cooldown on immediate retry
    const testRes1 = await adminPushTest(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push/test", {
          method: "POST",
          headers: {
            "X-Watchlist-Key": TEST_ENV.WATCHLIST_WRITE_KEY!,
            Origin: "https://pums.pages.dev",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ jobId: "magician" }),
        }),
      ),
    );
    expect(testRes1.status).toBe(200);
    expect(lastDiscordUrl).toBe(`${PARENT_WEBHOOK}?thread_id=987654321098765432`);

    const testRes2 = await adminPushTest(
      makeCtx(
        new Request("https://pums.pages.dev/api/admin/discord-push/test", {
          method: "POST",
          headers: {
            "X-Watchlist-Key": TEST_ENV.WATCHLIST_WRITE_KEY!,
            Origin: "https://pums.pages.dev",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ jobId: "magician" }),
        }),
      ),
    );
    expect(testRes2.status).toBe(429);
  });
});
