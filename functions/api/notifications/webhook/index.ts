import type { DiscordWebhookStatus } from "../../../../shared/types.ts";
import {
  getDiscordSession,
  isDiscordOAuthConfigured,
  verifySameOrigin,
} from "../../_lib/discordAuth.ts";
import { isSupabaseConfigured, supabaseFetch } from "../../_lib/supabase.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";

interface DiscordWebhookRow {
  owner_discord_id: string;
  webhook_preview: string;
  verify_code_hash: string | null;
  verify_expires_at: string | null;
  last_verify_sent_at: string | null;
  verified_at: string | null;
  enabled: boolean;
  invalid_reason: string | null;
}

function toStatus(row: DiscordWebhookRow | null): DiscordWebhookStatus {
  if (!row) {
    return {
      configured: false,
      verified: false,
      enabled: false,
      preview: null,
      invalidReason: null,
      pendingVerification: false,
      lastVerifySentAt: null,
    };
  }
  const pending =
    !row.verified_at &&
    Boolean(row.verify_code_hash) &&
    Boolean(row.verify_expires_at) &&
    Date.parse(row.verify_expires_at!) > Date.now();
  return {
    configured: true,
    verified: Boolean(row.verified_at),
    enabled: Boolean(row.enabled && row.verified_at),
    preview: row.webhook_preview,
    invalidReason: row.invalid_reason,
    pendingVerification: pending,
    lastVerifySentAt: row.last_verify_sent_at,
  };
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!isDiscordOAuthConfigured(env) || !isSupabaseConfigured(env)) {
    return jsonResponse(toStatus(null), 200);
  }
  const session = await getDiscordSession(request, env);
  if (!session) {
    return jsonResponse({ error: "請先登入 Discord 帳號。" }, 401);
  }

  const res = await supabaseFetch<DiscordWebhookRow[]>(
    env,
    `discord_webhooks?select=owner_discord_id,webhook_preview,verify_code_hash,verify_expires_at,last_verify_sent_at,verified_at,enabled,invalid_reason&owner_discord_id=eq.${encodeURIComponent(session.user.id)}&limit=1`,
  );
  if (!res.ok) {
    return jsonResponse({ error: "無法讀取 Webhook 設定。" }, 502);
  }
  return jsonResponse(toStatus(res.data?.[0] ?? null), 200);
};

export const onRequestPatch: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  if (!isDiscordOAuthConfigured(env) || !isSupabaseConfigured(env)) {
    return jsonResponse({ error: "伺服器尚未啟用 Discord 通知服務。" }, 503);
  }
  const session = await getDiscordSession(request, env);
  if (!session) {
    return jsonResponse({ error: "請先登入 Discord 帳號。" }, 401);
  }

  let body: { enabled?: unknown };
  try {
    body = (await request.json()) as { enabled?: unknown };
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  if (typeof body.enabled !== "boolean") {
    return jsonResponse({ error: "enabled must be a boolean" }, 400);
  }

  const existing = await supabaseFetch<DiscordWebhookRow[]>(
    env,
    `discord_webhooks?select=owner_discord_id,verified_at&owner_discord_id=eq.${encodeURIComponent(session.user.id)}&limit=1`,
  );
  const row = existing.data?.[0];
  if (!row) {
    return jsonResponse({ error: "尚未設定 Discord Webhook。" }, 404);
  }
  if (body.enabled && !row.verified_at) {
    return jsonResponse({ error: "請先完成 6 位數驗證碼驗證後才能啟用通知。" }, 409);
  }

  const patchRes = await supabaseFetch<DiscordWebhookRow[]>(
    env,
    `discord_webhooks?owner_discord_id=eq.${encodeURIComponent(session.user.id)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ enabled: body.enabled, invalid_reason: body.enabled ? null : undefined }),
    },
  );
  if (!patchRes.ok) {
    return jsonResponse({ error: "更新通知狀態失敗。" }, 502);
  }
  return jsonResponse(toStatus(patchRes.data?.[0] ?? null), 200);
};

export const onRequestDelete: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  if (!isDiscordOAuthConfigured(env) || !isSupabaseConfigured(env)) {
    return jsonResponse({ error: "伺服器尚未啟用 Discord 通知服務。" }, 503);
  }
  const session = await getDiscordSession(request, env);
  if (!session) {
    return jsonResponse({ error: "請先登入 Discord 帳號。" }, 401);
  }

  const delRes = await supabaseFetch<unknown>(
    env,
    `discord_webhooks?owner_discord_id=eq.${encodeURIComponent(session.user.id)}`,
    { method: "DELETE" },
  );
  if (!delRes.ok) {
    return jsonResponse({ error: "移除 Webhook 失敗。" }, 502);
  }
  return jsonResponse(toStatus(null), 200);
};
