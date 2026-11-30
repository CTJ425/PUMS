import { sha256Hex } from "../../../shared/discord.ts";
import {
  clearAdminSessionCookie,
  isHttpsRequest,
  isSupabaseConfigured,
  privateJsonResponse,
  readAdminSessionToken,
  supabaseFetch,
  verifySameOrigin,
} from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return privateJsonResponse({ error: "Invalid request origin" }, 403);
  }

  const token = readAdminSessionToken(request);
  if (token && /^[a-f0-9]{64}$/.test(token) && isSupabaseConfigured(env)) {
    const tokenHash = await sha256Hex(token);
    await supabaseFetch<unknown>(
      env,
      `admin_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`,
      { method: "DELETE" },
    ).catch(() => {});
  }

  return privateJsonResponse(
    { ok: true },
    200,
    { "Set-Cookie": clearAdminSessionCookie(isHttpsRequest(request)) },
  );
};
