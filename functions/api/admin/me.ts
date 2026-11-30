import {
  isSupabaseConfigured,
  privateJsonResponse,
  verifyAdminSession,
} from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!isSupabaseConfigured(env)) {
    return privateJsonResponse({ configured: false, authenticated: false, username: null }, 200);
  }
  const auth = await verifyAdminSession(request, env);
  if (!auth.ok) {
    return privateJsonResponse({ configured: true, authenticated: false, username: null }, 200);
  }
  return privateJsonResponse(
    { configured: true, authenticated: true, username: auth.username ?? "admin" },
    200,
  );
};
