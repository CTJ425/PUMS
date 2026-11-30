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
import type { DiscordJobRuleRow, DiscordPushConfigRow } from "./index.ts";

const TEST_COOLDOWN_MS = 30_000;

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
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
  if (rawJobId === "default") {
    const cfgRes = await supabaseFetch<DiscordPushConfigRow[]>(
      env,
      "discord_push_config?select=id,default_webhook_url&id=eq.default&limit=1",
    );
    const defaultUrl = cfgRes.ok ? (cfgRes.data?.[0]?.default_webhook_url ?? null) : null;
    const target = resolveJobWebhookTarget(defaultUrl, { webhookUrl: null, threadId: null });
    if (!target) {
      return privateJsonResponse({ error: "尚未儲存預設父頻道 Webhook URL。" }, 400);
    }
    const nowIso = new Date().toISOString();
    let discordRes: Response;
    let discordText = "";
    try {
      discordRes = await fetch(target.url, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "PUMS 交易所撿便宜機器人",
          embeds: [
            {
              title: "✅ 測試連線成功｜預設父頻道 Webhook",
              description:
                "此預設父頻道 Webhook 連線正常！若此為論壇頻道（Forum），請為各職業填入子討論串 Thread ID 後點擊各職業的「發送測試」。",
              color: 0x15803d,
              timestamp: nowIso,
            },
          ],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!discordRes.ok) discordText = await discordRes.text().catch(() => "");
    } catch {
      return privateJsonResponse({ error: "無法連線至 Discord Webhook，請確認網址是否正確。" }, 502);
    }
    if (!discordRes.ok) {
      const classified = classifyDiscordError(discordRes.status, discordText, "default_webhook");
      return privateJsonResponse({ error: classified.userMessageZh, code: classified.codeKey }, 400);
    }
    return privateJsonResponse({ ok: true, sentAt: nowIso, via: "default_webhook" }, 200);
  }

  if (!isSpotlightJobId(rawJobId)) {
    return privateJsonResponse({ error: "無效的職業代碼。" }, 400);
  }
  const jobId = rawJobId;

  const [cfgRes, jobRes] = await Promise.all([
    supabaseFetch<DiscordPushConfigRow[]>(
      env,
      "discord_push_config?select=id,default_webhook_url&id=eq.default&limit=1",
    ),
    supabaseFetch<DiscordJobRuleRow[]>(
      env,
      `discord_job_rules?select=job_id,webhook_url,thread_id,last_test_sent_at&job_id=eq.${encodeURIComponent(jobId)}&limit=1`,
    ),
  ]);
  if (!cfgRes.ok || !jobRes.ok) {
    return privateJsonResponse({ error: "無法讀取設定資料。" }, 502);
  }

  const cfgRow = cfgRes.data?.[0] ?? null;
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

  const target = resolveJobWebhookTarget(cfgRow?.default_webhook_url ?? null, {
    webhookUrl: jobRow.webhook_url ?? null,
    threadId: jobRow.thread_id,
  });
  if (!target) {
    return privateJsonResponse(
      { error: "尚未設定預設父頻道 Webhook 或此職業的獨立 Webhook，請先儲存後再測試。" },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
  let discordRes: Response;
  let discordText = "";
  try {
    discordRes = await fetch(target.url, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "PUMS 交易所撿便宜機器人",
        embeds: [
          {
            title: `✅ 測試連線成功｜${jobLabel}專屬推送頻道`,
            description: `此頻道已成功綁定 **${jobLabel}** 的職業重點裝備自動推送（來源：${target.via === "job_webhook" ? "職業獨立 Webhook" : "預設父頻道 Webhook"}${jobRow.thread_id ? ` · Thread ${jobRow.thread_id}` : ""}）。`,
            color: 0x15803d,
            timestamp: nowIso,
          },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!discordRes.ok) {
      discordText = await discordRes.text().catch(() => "");
    }
  } catch {
    return privateJsonResponse({ error: "無法連線至 Discord Webhook，請確認網址是否正確。" }, 502);
  }

  if (!discordRes.ok) {
    const classified = classifyDiscordError(discordRes.status, discordText, target.via);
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

  return privateJsonResponse({ ok: true, sentAt: nowIso, via: target.via }, 200);
};
