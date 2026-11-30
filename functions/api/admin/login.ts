import { sha256Hex } from "../../../shared/discord.ts";
import {
  ADMIN_SESSION_REMEMBER_SECONDS,
  ADMIN_SESSION_SHORT_SECONDS,
  buildAdminSessionCookie,
  isHttpsRequest,
  isSupabaseConfigured,
  privateJsonResponse,
  supabaseFetch,
  verifySameOrigin,
} from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

interface VerifyLoginRpcResult {
  ok: boolean;
  admin_id?: string;
  username?: string;
  reason?: string;
  locked_until?: string;
  remaining_attempts?: number;
}

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return privateJsonResponse({ error: "Invalid request origin" }, 403);
  }
  if (!isSupabaseConfigured(env)) {
    return privateJsonResponse({ error: "資料庫尚未設定，無法登入。" }, 503);
  }

  let body: { username?: unknown; password?: unknown; rememberMe?: unknown };
  try {
    body = (await request.json()) as {
      username?: unknown;
      password?: unknown;
      rememberMe?: unknown;
    };
  } catch {
    return privateJsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const rememberMe = body.rememberMe !== false;
  if (!username || !password || username.length > 64 || password.length > 128) {
    return privateJsonResponse({ error: "請輸入管理員帳號與密碼。" }, 400);
  }

  const rpcRes = await supabaseFetch<VerifyLoginRpcResult>(env, "rpc/verify_admin_login", {
    method: "POST",
    body: JSON.stringify({ p_username: username, p_password: password }),
  });
  if (!rpcRes.ok || !rpcRes.data) {
    return privateJsonResponse(
      { error: "登入驗證服務失敗（請確認已執行 0005 migration）。" },
      502,
    );
  }

  const result = rpcRes.data;
  if (!result.ok || !result.admin_id) {
    if (result.reason === "locked") {
      return privateJsonResponse(
        { error: "登入失敗次數過多，帳號已暫時鎖定 15 分鐘。" },
        429,
      );
    }
    const rem =
      typeof result.remaining_attempts === "number"
        ? `（剩餘 ${result.remaining_attempts} 次機會）`
        : "";
    return privateJsonResponse({ error: `帳號或密碼錯誤${rem}。` }, 401);
  }

  // Generate fresh 32-byte random session token (prevents session fixation)
  const rawBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = [...rawBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const tokenHash = await sha256Hex(token);
  const ttlSeconds = rememberMe ? ADMIN_SESSION_REMEMBER_SECONDS : ADMIN_SESSION_SHORT_SECONDS;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

  const sessRes = await supabaseFetch<unknown>(env, "admin_sessions", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify([
      {
        token_hash: tokenHash,
        admin_id: result.admin_id,
        expires_at: expiresAt,
      },
    ]),
  });
  if (!sessRes.ok) {
    return privateJsonResponse({ error: "建立登入階段失敗，請稍後再試。" }, 502);
  }

  return privateJsonResponse(
    { ok: true, username: result.username ?? username, rememberMe },
    200,
    {
      "Set-Cookie": buildAdminSessionCookie(
        token,
        isHttpsRequest(request),
        rememberMe ? ADMIN_SESSION_REMEMBER_SECONDS : undefined,
      ),
    },
  );
};
