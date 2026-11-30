import { timingSafeEqualStr } from "../../../shared/discord.ts";
import type { DiscordUser } from "../../../shared/types.ts";
import { verifyWatchlistWriteKey } from "./supabase.ts";
import type { PagesEnv } from "./upstream.ts";

export const SESSION_COOKIE_NAME = "pums_dc_session";
export const OAUTH_STATE_COOKIE_NAME = "pums_dc_oauth_state";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface DiscordSession {
  user: DiscordUser;
  exp: number;
}

export function isDiscordOAuthConfigured(env: PagesEnv): boolean {
  return Boolean(
    env.DISCORD_CLIENT_ID?.trim() &&
      env.DISCORD_CLIENT_SECRET?.trim() &&
      env.DISCORD_SESSION_SECRET?.trim(),
  );
}

export function isHttpsRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return true;
  }
}

export function getWebhookEncryptionKey(env: PagesEnv): string | null {
  return env.WEBHOOK_ENCRYPTION_KEY?.trim() || env.DISCORD_SESSION_SECRET?.trim() || null;
}

/** Defense-in-depth CSRF Origin check for cookie-authenticated mutations. */
export function verifySameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToString(input: string): string | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

async function hmacSign(payloadB64: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function createSessionCookie(
  user: DiscordUser,
  secret: string,
  secure: boolean,
): Promise<string> {
  const session: DiscordSession = {
    user,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
  };
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(session)));
  const sig = await hmacSign(payloadB64, secret);
  const value = `${payloadB64}.${sig}`;
  return [
    `${SESSION_COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  return [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function createOAuthStateCookie(state: string, secure: boolean): string {
  return [
    `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(state)}`,
    "Path=/api/auth/discord",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=600",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function clearOAuthStateCookie(secure: boolean): string {
  return [
    `${OAUTH_STATE_COOKIE_NAME}=`,
    "Path=/api/auth/discord",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export async function getDiscordSession(
  request: Request,
  env: PagesEnv,
): Promise<DiscordSession | null> {
  const secret = env.DISCORD_SESSION_SECRET?.trim();
  if (!secret) return null;
  const raw = readCookie(request, SESSION_COOKIE_NAME);
  if (!raw) return null;
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  if (!payloadB64 || !sig) return null;

  const expectedSig = await hmacSign(payloadB64, secret);
  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  const jsonText = base64UrlToString(payloadB64);
  if (!jsonText) return null;
  try {
    const parsed = JSON.parse(jsonText) as DiscordSession;
    if (!parsed?.user?.id || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export type WatchlistAuthResult =
  | { ok: true; ownerId: string; mode: "discord" | "legacy"; user?: DiscordUser }
  | { ok: false; status: number; reason: string; requiresDiscordAuth?: boolean };

/**
 * Resolves the authenticated watchlist owner:
 * - When Discord OAuth2 is configured: requires a valid Discord session cookie (multi-user isolated).
 * - When Discord OAuth2 is NOT configured: falls back to legacy shared watchlist (write requires X-Watchlist-Key).
 */
export async function resolveWatchlistOwner(
  request: Request,
  env: PagesEnv,
  requireWrite: boolean,
): Promise<WatchlistAuthResult> {
  if (isDiscordOAuthConfigured(env)) {
    const session = await getDiscordSession(request, env);
    if (!session) {
      return {
        ok: false,
        status: 401,
        reason: "請先登入 Discord 帳號以管理個人追蹤清單與通知。",
        requiresDiscordAuth: true,
      };
    }
    return { ok: true, ownerId: session.user.id, mode: "discord", user: session.user };
  }

  if (requireWrite) {
    const legacy = await verifyWatchlistWriteKey(request, env);
    if (!legacy.ok) {
      return { ok: false, status: legacy.status, reason: legacy.reason ?? "Unauthorized" };
    }
  }
  return { ok: true, ownerId: "legacy", mode: "legacy" };
}
