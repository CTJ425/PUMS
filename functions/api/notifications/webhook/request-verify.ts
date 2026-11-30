import {
  encryptSecret,
  generateSixDigitCode,
  parseDiscordWebhookUrl,
  sha256Hex,
} from "../../../../shared/discord.ts";
import {
  getDiscordSession,
  getWebhookEncryptionKey,
  isDiscordOAuthConfigured,
  verifySameOrigin,
} from "../../_lib/discordAuth.ts";
import { isSupabaseConfigured, supabaseFetch } from "../../_lib/supabase.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";

const VERIFY_COOLDOWN_MS = 60_000;
const VERIFY_TTL_MS = 10 * 60_000;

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

  let body: { webhookUrl?: unknown };
  try {
    body = (await request.json()) as { webhookUrl?: unknown };
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const parsed = parseDiscordWebhookUrl(typeof body.webhookUrl === "string" ? body.webhookUrl : "");
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, 400);
  }

  // Enforce 60s anti-spam cooldown per user
  const existingRes = await supabaseFetch<Array<{ last_verify_sent_at: string | null }>>(
    env,
    `discord_webhooks?select=last_verify_sent_at&owner_discord_id=eq.${encodeURIComponent(session.user.id)}&limit=1`,
  );
  if (!existingRes.ok) {
    return jsonResponse({ error: "資料庫讀取失敗。" }, 502);
  }
  const lastSent = existingRes.data?.[0]?.last_verify_sent_at;
  if (lastSent) {
    const elapsed = Date.now() - Date.parse(lastSent);
    if (Number.isFinite(elapsed) && elapsed < VERIFY_COOLDOWN_MS) {
      const waitSec = Math.ceil((VERIFY_COOLDOWN_MS - elapsed) / 1000);
      return jsonResponse({ error: `發送過於頻繁，請於 ${waitSec} 秒後再試。` }, 429);
    }
  }

  const code = generateSixDigitCode();
  const codeHash = await sha256Hex(`${session.user.id}:${code}`);
  const webhookUrlEnc = await encryptSecret(parsed.url, encKey);
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + VERIFY_TTL_MS).toISOString();

  // Send 6-digit verification code to Discord channel (strict redirect: "error" against SSRF)
  const displayName = session.user.globalName || session.user.username;
  let discordRes: Response;
  try {
    discordRes = await fetch(parsed.url, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "PUMS 交易所看板",
        embeds: [
          {
            title: "🔐 Discord Webhook 驗證碼",
            description: `使用者 **${displayName}** 正在綁定此頻道接收低價追蹤提醒。\n請於 10 分鐘內回到網頁輸入以下 6 位數驗證碼：`,
            color: 0xea580c,
            fields: [{ name: "驗證碼", value: `\`${code}\``, inline: true }],
            footer: { text: "若非本人操作，請忽略此訊息。" },
            timestamp: nowIso,
          },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return jsonResponse({ error: "無法連線至 Discord Webhook，請確認網址是否正確。" }, 502);
  }

  if (!discordRes.ok) {
    const msg =
      discordRes.status === 401 || discordRes.status === 404
        ? "Discord Webhook 無效或已被刪除，請重新產生。"
        : `Discord 回傳錯誤 (${discordRes.status})，請稍後再試。`;
    return jsonResponse({ error: msg }, 400);
  }

  const upsertRes = await supabaseFetch<unknown>(
    env,
    "discord_webhooks?on_conflict=owner_discord_id",
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([
        {
          owner_discord_id: session.user.id,
          discord_username: displayName,
          webhook_url_enc: webhookUrlEnc,
          webhook_preview: parsed.preview,
          verify_code_hash: codeHash,
          verify_expires_at: expiresIso,
          verify_attempts: 0,
          last_verify_sent_at: nowIso,
          verified_at: null,
          enabled: false,
          invalid_reason: null,
        },
      ]),
    },
  );
  if (!upsertRes.ok) {
    return jsonResponse({ error: "儲存驗證狀態失敗。" }, 502);
  }

  return jsonResponse(
    {
      configured: true,
      verified: false,
      enabled: false,
      preview: parsed.preview,
      invalidReason: null,
      pendingVerification: true,
      lastVerifySentAt: nowIso,
    },
    200,
  );
};
