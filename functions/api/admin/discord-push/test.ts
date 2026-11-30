import {
  classifyDiscordError,
  resolveJobWebhookTarget,
} from "../../../../shared/discordPush.ts";
import { SPOTLIGHT_JOBS, isSpotlightJobId } from "../../../../shared/spotlight.ts";
import {
  isSupabaseConfigured,
  privateJsonResponse,
  supabaseFetch,
  verifyAdminSession,
  verifySameOrigin,
} from "../../_lib/supabase.ts";
import type { PagesEnv } from "../../_lib/upstream.ts";
import type { DiscordJobRuleRow } from "./index.ts";

const TEST_COOLDOWN_MS = 30_000;
const DISCORD_FETCH_TIMEOUT_MS = 8_000;
const DISCORD_USER_AGENT = "PUMS-Market-Companion/1.0";

function redactErrorSummary(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return raw.replace(/https?:\/\/\S+/gi, "[redacted-url]").slice(0, 200);
}

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
  try {
    if (!verifySameOrigin(request)) {
      return privateJsonResponse({ error: "Invalid request origin" }, 403);
    }
    const auth = await verifyAdminSession(request, env);
    if (!auth.ok) {
      return privateJsonResponse({ error: auth.reason }, auth.status);
    }
    if (!isSupabaseConfigured(env)) {
      return privateJsonResponse({ error: "Supabase is not configured" }, 503);
    }

    let body: { jobId?: unknown };
    try {
      body = (await request.json()) as { jobId?: unknown };
    } catch {
      return privateJsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const rawJobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    if (!isSpotlightJobId(rawJobId)) {
      return privateJsonResponse({ error: "無效的職業代碼。" }, 400);
    }
    const jobId = rawJobId;

    const jobRes = await supabaseFetch<DiscordJobRuleRow[]>(
      env,
      `discord_job_rules?select=job_id,webhook_url,last_test_sent_at&job_id=eq.${encodeURIComponent(jobId)}&limit=1`,
    );
    if (!jobRes.ok) {
      return privateJsonResponse({ error: "無法讀取設定資料。" }, 502);
    }

    const jobRow = jobRes.data?.[0] ?? null;
    if (!jobRow) {
      return privateJsonResponse({ error: "找不到該職業規則設定，請先儲存一次設定。" }, 404);
    }

    if (jobRow.last_test_sent_at) {
      const elapsed = Date.now() - Date.parse(jobRow.last_test_sent_at);
      if (Number.isFinite(elapsed) && elapsed < TEST_COOLDOWN_MS) {
        const waitSec = Math.ceil((TEST_COOLDOWN_MS - elapsed) / 1000);
        return privateJsonResponse({ error: `發送過於頻繁，請於 ${waitSec} 秒後再試。` }, 429);
      }
    }

    const targetUrl = resolveJobWebhookTarget(jobRow.webhook_url);
    if (!targetUrl) {
      return privateJsonResponse(
        { error: "尚未設定此職業的 Discord Webhook URL，請先貼上並儲存後再測試。" },
        400,
      );
    }

    const nowIso = new Date().toISOString();
    const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
    let discordRes: Response;
    let discordText = "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCORD_FETCH_TIMEOUT_MS);
    try {
      discordRes = await fetch(targetUrl, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": DISCORD_USER_AGENT,
        },
        body: JSON.stringify({
          username: "PUMS 交易所撿便宜機器人",
          embeds: [
            {
              title: `✅ 測試連線成功｜${jobLabel}專屬推送頻道`,
              description: `此頻道已成功綁定 **${jobLabel}** 的職業重點裝備自動推送。`,
              color: 0x15803d,
              timestamp: nowIso,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (discordRes.status >= 300 && discordRes.status < 400) {
        await discordRes.body?.cancel().catch(() => {});
        console.error(
          `[discord-push/test] rejected redirect status=${discordRes.status} job=${jobId}`,
        );
        return privateJsonResponse(
          {
            error: "Discord Webhook 回傳了非預期的重新導向，已基於安全考量中止發送。",
            code: "discord_redirect_blocked",
          },
          502,
        );
      }

      if (discordRes.ok) {
        await discordRes.body?.cancel().catch(() => {});
      } else {
        discordText = await discordRes.text().catch(() => "");
      }
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
      console.error(
        `[discord-push/test] fetch failed job=${jobId} timeout=${isTimeout}: ${redactErrorSummary(err)}`,
      );
      return privateJsonResponse(
        {
          error: isTimeout
            ? "連線至 Discord Webhook 逾時（超過 8 秒），請稍後再試。"
            : "無法連線至 Discord Webhook，請確認網址是否正確或稍後再試。",
          code: isTimeout ? "discord_timeout" : "discord_network_error",
        },
        isTimeout ? 504 : 502,
      );
    } finally {
      clearTimeout(timer);
    }

    if (!discordRes.ok) {
      const classified = classifyDiscordError(discordRes.status, discordText);
      await supabaseFetch<unknown>(
        env,
        `discord_job_rules?job_id=eq.${encodeURIComponent(jobId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ last_error: classified.codeKey }),
        },
      );
      return privateJsonResponse({ error: classified.userMessageZh, code: classified.codeKey }, 400);
    }

    await supabaseFetch<unknown>(
      env,
      `discord_job_rules?job_id=eq.${encodeURIComponent(jobId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ last_test_sent_at: nowIso, last_error: null }),
      },
    );

    return privateJsonResponse({ ok: true, sentAt: nowIso }, 200);
  } catch (err) {
    console.error(`[discord-push/test] unhandled error: ${redactErrorSummary(err)}`);
    return privateJsonResponse(
      { error: "伺服器處理測試推送時發生未預期錯誤，請稍後再試。", code: "internal_error" },
      500,
    );
  }
};
