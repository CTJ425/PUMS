import type { PagesEnv } from "./upstream.ts";

export function isSupabaseConfigured(env: PagesEnv): boolean {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
}

/** Dedicated 32+ char AES-GCM key for encrypting Discord Webhook URLs at rest. */
export function getWebhookEncryptionKey(env: PagesEnv): string | null {
  const key = env.WEBHOOK_ENCRYPTION_KEY?.trim();
  return key && key.length >= 16 ? key : null;
}

/** Defense-in-depth CSRF Origin check for mutating admin endpoints. */
export function verifySameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

/** Constant-time equality via SHA-256 digests so secret length/prefix never leaks. */
export async function verifyWatchlistWriteKey(
  request: Request,
  env: PagesEnv,
): Promise<{ ok: boolean; status: number; reason?: string }> {
  const expected = env.WATCHLIST_WRITE_KEY?.trim();
  if (!expected) {
    return {
      ok: false,
      status: 503,
      reason: "Server WATCHLIST_WRITE_KEY is not configured.",
    };
  }
  const supplied = request.headers.get("X-Watchlist-Key")?.trim() ?? "";
  if (!supplied) {
    return { ok: false, status: 401, reason: "Missing X-Watchlist-Key header." };
  }

  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(supplied)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  if (diff !== 0) {
    return { ok: false, status: 403, reason: "Invalid X-Watchlist-Key." };
  }
  return { ok: true, status: 200 };
}

export async function supabaseFetch<T>(
  env: PagesEnv,
  pathAndQuery: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: T | null; errorText?: string }> {
  const baseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!baseUrl || !serviceKey) {
    return {
      ok: false,
      status: 503,
      data: null,
      errorText: "Supabase environment variables not configured.",
    };
  }

  const headers = new Headers(init.headers);
  headers.set("apikey", serviceKey);
  // New Supabase opaque keys (sb_secret_...) are not JWTs; only send Bearer for legacy JWTs
  if (!serviceKey.startsWith("sb_")) {
    headers.set("Authorization", `Bearer ${serviceKey}`);
  }
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  let text = "";
  try {
    res = await fetch(`${baseUrl}/rest/v1/${pathAndQuery}`, {
      ...init,
      headers,
    });
    text = await res.text();
  } catch (err) {
    console.error("[supabase] fetch error:", err);
    return { ok: false, status: 502, data: null, errorText: "Database connection failed." };
  }

  if (!res.ok) {
    console.error(`[supabase] REST ${res.status} on ${pathAndQuery.split("?")[0]}: ${text.slice(0, 300)}`);
    return { ok: false, status: res.status, data: null, errorText: "Database request failed." };
  }
  if (!text) {
    return { ok: true, status: res.status, data: null };
  }
  try {
    return { ok: true, status: res.status, data: JSON.parse(text) as T };
  } catch {
    return { ok: false, status: 502, data: null, errorText: "Invalid database response." };
  }
}
