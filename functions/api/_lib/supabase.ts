import { sha256Hex } from "../../../shared/discord.ts";
import type { PagesEnv } from "./upstream.ts";

export const ADMIN_SESSION_COOKIE = "pums_admin_session";
export const ADMIN_SESSION_REMEMBER_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const ADMIN_SESSION_SHORT_SECONDS = 12 * 60 * 60; // 12 hours (browser session cookie)

export function isSupabaseConfigured(env: PagesEnv): boolean {
  return Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function isHttpsRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return true;
  }
}

export function getSessionCookieName(secure: boolean): string {
  return secure ? `__Host-${ADMIN_SESSION_COOKIE}` : ADMIN_SESSION_COOKIE;
}

/**
 * Strict CSRF same-origin check for cookie-authenticated mutations.
 * Requires Origin (or fallback Referer origin) to match the request origin.
 */
export function verifySameOrigin(request: Request): boolean {
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }
  const origin = request.headers.get("Origin");
  if (origin) {
    return origin === expectedOrigin;
  }
  const referer = request.headers.get("Referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }
  return false;
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function readAdminSessionToken(request: Request): string | null {
  return (
    readCookie(request, `__Host-${ADMIN_SESSION_COOKIE}`) ??
    readCookie(request, ADMIN_SESSION_COOKIE)
  );
}

export function buildAdminSessionCookie(
  token: string,
  secure: boolean,
  persistentMaxAgeSeconds?: number,
): string {
  return [
    `${getSessionCookieName(secure)}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(persistentMaxAgeSeconds != null ? [`Max-Age=${persistentMaxAgeSeconds}`] : []),
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function clearAdminSessionCookie(secure: boolean): string {
  return [
    `${getSessionCookieName(secure)}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function privateJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      ...extraHeaders,
    },
  });
}

export interface AdminSessionAuthResult {
  ok: boolean;
  status: number;
  adminId?: string;
  username?: string;
  tokenHash?: string;
  reason?: string;
}

/** Verifies admin session cookie against public.admin_sessions in Supabase. */
export async function verifyAdminSession(
  request: Request,
  env: PagesEnv,
): Promise<AdminSessionAuthResult> {
  if (!isSupabaseConfigured(env)) {
    return { ok: false, status: 503, reason: "Supabase is not configured." };
  }
  const token = readAdminSessionToken(request);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    return { ok: false, status: 401, reason: "請先登入管理員帳號。" };
  }

  const tokenHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();
  const sessRes = await supabaseFetch<Array<{ admin_id: string; expires_at: string }>>(
    env,
    `admin_sessions?select=admin_id,expires_at&token_hash=eq.${encodeURIComponent(tokenHash)}&expires_at=gt.${encodeURIComponent(nowIso)}&limit=1`,
  );
  if (!sessRes.ok) {
    return { ok: false, status: 502, reason: "驗證連線失敗，請稍後再試。" };
  }
  const session = sessRes.data?.[0];
  if (!session) {
    return { ok: false, status: 401, reason: "管理員登入已逾時，請重新登入。" };
  }

  const acctRes = await supabaseFetch<Array<{ username: string }>>(
    env,
    `admin_accounts?select=username&id=eq.${encodeURIComponent(session.admin_id)}&limit=1`,
  );
  return {
    ok: true,
    status: 200,
    adminId: session.admin_id,
    username: acctRes.data?.[0]?.username ?? "admin",
    tokenHash,
  };
}

const SUPABASE_FETCH_TIMEOUT_MS = 8_000;

export async function supabaseFetch<T>(
  env: PagesEnv,
  pathAndQuery: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: T | null; errorText?: string }> {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseUrl || !serviceKey) {
    return {
      ok: false,
      status: 503,
      data: null,
      errorText: "Supabase environment variables not configured.",
    };
  }

  const controller = init.signal ? null : new AbortController();
  const timer = controller
    ? setTimeout(() => controller.abort(), SUPABASE_FETCH_TIMEOUT_MS)
    : null;

  let res: Response;
  let text = "";
  try {
    const headers = new Headers(init.headers);
    headers.set("apikey", serviceKey);
    if (!serviceKey.startsWith("sb_")) {
      headers.set("Authorization", `Bearer ${serviceKey}`);
    }
    if (!headers.has("Content-Type") && init.body) {
      headers.set("Content-Type", "application/json");
    }

    res = await fetch(`${baseUrl}/rest/v1/${pathAndQuery}`, {
      ...init,
      headers,
      signal: init.signal ?? controller?.signal,
    });
    text = await res.text();
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    console.error("[supabase] fetch error:", isTimeout ? "timeout" : err);
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      data: null,
      errorText: isTimeout ? "Database request timed out." : "Database connection failed.",
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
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
