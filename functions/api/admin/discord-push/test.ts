import { decryptSecret } from "../../../../shared/discord.ts";
import {
  classifyDiscordError,
  resolveJobWebhookTarget,
} from "../../../../shared/discordPush.ts";
import { SPOTLIGHT_JOBS, isSpotlightJobId } from "../../../../shared/spotlight.ts";
import {
  getWebhookEncryptionKey,
  isSupabaseConfigured,
  supabaseFetch,
  verifySameOrigin,
  verifyWatchlistWriteKey,
} from "../../_lib/supabase.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";
import type { DiscordJobRuleRow, DiscordPushConfigRow } from "./index.ts";

const TEST_COOLDOWN_MS = 30_000;

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  const auth = await verifyWatchlistWriteKey(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.reason }, auth.status);
  }
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ error: "Supabase is not configured" }, 503);
  }
  const encKey = getWebhookEncryptionKey(env);
  if (!encKey) {
    return jsonResponse({ error: "伺服器尚未設定 WEBHOOK_ENCRYPTION_KEY。" }, 503);
  }

  let body: { jobId?: unknown };
  try {
    body = (await request.json()) as { jobId?: unknown };
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  if (typeof body.jobId !== "string" || !isSpotlightJobId(body.jobId)) {
    return jsonResponse({ error: "無效的職業代碼。" }, 400);
  }
  const jobId = body.jobId;

  const [cfgRes, jobRes] = await Promise.all([
    supabaseFetch<DiscordPushConfigRow[]>(
      env,
      "discord_push_config?select=*&id=eq.default&limit=1",
    ),
    supabaseFetch<DiscordJobRuleRow[]>(
      env,
      `discord_job_rules?select=*&job_id=eq.${encodeURIComponent(jobId)}&limit=1`,
    ),
  ]);
  if (!cfgRes.ok || !jobRes.ok) {
    return jsonResponse({ error: "無法讀取設定資料。" }, 502);
  }

  const cfgRow = cfgRes.data?.[0] ?? null;
  const jobRow = jobRes.data?.[0] ?? null;
  if (!jobRow) {
    return jsonResponse({ error: "找不到該職業規則設定，請先儲存一次設定。" }, 404);
  }

  // Persistent 30s per-job test cooldown
  if (jobRow.last_test_sent_at) {
    const elapsed = Date.now() - Date.parse(jobRow.last_test_sent_at);
    if (Number.isFinite(elapsed) && elapsed < TEST_COOLDOWN_MS) {
      const waitSec = Math.ceil((TEST_COOLDOWN_MS - elapsed) / 1000);
      return jsonResponse({ error: `發送過於頻繁，請於 ${waitSec} 秒後再試。` }, 429);
    }
  }

  const defaultUrl = cfgRow?.default_webhook_url_enc
    ? await decryptSecret(cfgRow.default_webhook_url_enc, encKey)
    : null;
  const jobUrl = jobRow.webhook_url_enc
    ? await decryptSecret(jobRow.webhook_url_enc, encKey)
    : null;

  const target = resolveJobWebhookTarget(defaultUrl, {
    webhookUrl: jobUrl,
    threadId: jobRow.thread_id,
  });
  if (!target) {
    return jsonResponse(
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
    return jsonResponse({ error: "無法連線至 Discord Webhook，請確認網址是否正確。" }, 502);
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
    return jsonResponse({ error: classified.userMessageZh, code: classified.codeKey }, 400);
  }

  await supabaseFetch<unknown>(
    env,
    `discord_job_rules?job_id=eq.${encodeURIComponent(jobId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ last_test_sent_at: nowIso, last_error: null }),
    },
  );

  return jsonResponse({ ok: true, sentAt: nowIso, via: target.via }, 200);
};
