import { decryptSecret, sha256Hex, timingSafeEqualStr } from "../../../../shared/discord.ts";
import {
  getDiscordSession,
  getWebhookEncryptionKey,
  isDiscordOAuthConfigured,
  verifySameOrigin,
} from "../../_lib/discordAuth.ts";
import { isSupabaseConfigured, supabaseFetch } from "../../_lib/supabase.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";

const MAX_VERIFY_ATTEMPTS = 5;

interface WebhookVerifyRow {
  owner_discord_id: string;
  webhook_url_enc: string;
  webhook_preview: string;
  verify_code_hash: string | null;
  verify_expires_at: string | null;
  verify_attempts: number;
  last_verify_sent_at: string | null;
}

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  const encKey = getWebhookEncryptionKey(env);
  if (!isDiscordOAuthConfigured(env) || !isSupabaseConfigured(env) || !encKey) {
    return jsonResponse({ error: "伺服器尚未啟用 Discord 通知服務。" }, 503);
  }
  const session = await getDiscordSession(request, env);
  if (!session) {
    return jsonResponse({ error: "請先登入 Discord 帳號。" }, 401);
  }

  let body: { code?: unknown };
  try {
    body = (await request.json()) as { code?: unknown };
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) {
    return jsonResponse({ error: "請輸入 6 位數字驗證碼。" }, 400);
  }

  const res = await supabaseFetch<WebhookVerifyRow[]>(
    env,
    `discord_webhooks?select=owner_discord_id,webhook_url_enc,webhook_preview,verify_code_hash,verify_expires_at,verify_attempts,last_verify_sent_at&owner_discord_id=eq.${encodeURIComponent(session.user.id)}&limit=1`,
  );
  if (!res.ok) {
    return jsonResponse({ error: "資料庫讀取失敗。" }, 502);
  }
  const row = res.data?.[0];
  if (!row || !row.verify_code_hash || !row.verify_expires_at) {
    return jsonResponse({ error: "尚無待驗證的請求，請先寄送驗證碼。" }, 400);
  }
  if (Date.parse(row.verify_expires_at) <= Date.now()) {
    return jsonResponse({ error: "驗證碼已過期，請重新寄送。" }, 400);
  }
  if ((row.verify_attempts ?? 0) >= MAX_VERIFY_ATTEMPTS) {
    return jsonResponse({ error: "驗證失敗次數過多，請重新寄送新的驗證碼。" }, 429);
  }

  const candidateHash = await sha256Hex(`${session.user.id}:${code}`);
  if (!timingSafeEqualStr(candidateHash, row.verify_code_hash)) {
    const nextAttempts = (row.verify_attempts ?? 0) + 1;
    const locked = nextAttempts >= MAX_VERIFY_ATTEMPTS;
    await supabaseFetch<unknown>(
      env,
      `discord_webhooks?owner_discord_id=eq.${encodeURIComponent(session.user.id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(
          locked
            ? { verify_attempts: nextAttempts, verify_code_hash: null, verify_expires_at: null }
            : { verify_attempts: nextAttempts },
        ),
      },
    );
    return jsonResponse(
      {
        error: locked
          ? "驗證失敗已達 5 次上限，驗證碼已失效，請重新寄送。"
          : `驗證碼不正確（剩餘 ${MAX_VERIFY_ATTEMPTS - nextAttempts} 次機會）。`,
      },
      locked ? 429 : 400,
    );
  }

  const nowIso = new Date().toISOString();
  const patchRes = await supabaseFetch<unknown>(
    env,
    `discord_webhooks?owner_discord_id=eq.${encodeURIComponent(session.user.id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        verified_at: nowIso,
        enabled: true,
        verify_code_hash: null,
        verify_expires_at: null,
        verify_attempts: 0,
        invalid_reason: null,
      }),
    },
  );
  if (!patchRes.ok) {
    return jsonResponse({ error: "寫入驗證結果失敗。" }, 502);
  }

  // Best-effort confirmation ping to Discord
  const plainUrl = await decryptSecret(row.webhook_url_enc, encKey);
  if (plainUrl) {
    await fetch(plainUrl, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "PUMS 交易所看板",
        embeds: [
          {
            title: "✅ Discord 低價提醒已啟用",
            description:
              "此頻道已完成驗證！當您追蹤清單中的道具最低價跌破設定目標價時，系統每 5 分鐘會自動發送通知。",
            color: 0x15803d,
            timestamp: nowIso,
          },
        ],
      }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }

  return jsonResponse(
    {
      configured: true,
      verified: true,
      enabled: true,
      preview: row.webhook_preview,
      invalidReason: null,
      pendingVerification: false,
      lastVerifySentAt: row.last_verify_sent_at,
    },
    200,
  );
};
