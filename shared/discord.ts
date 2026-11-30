const DISCORD_WEBHOOK_HOSTS = new Set(["discord.com", "discordapp.com"]);
const DISCORD_WEBHOOK_PATH_RE = /^\/api\/webhooks\/(\d{17,20})\/([A-Za-z0-9_-]{60,128})$/;

export const DEFAULT_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours

export type ParsedDiscordWebhook =
  | { ok: true; url: string; webhookId: string; preview: string }
  | { ok: false; error: string };

/**
 * Strict SSRF-safe Discord Webhook URL parser & normalizer.
 * Rejects non-HTTPS, credentials, ports, query strings, hashes, and non-Discord hosts.
 */
export function parseDiscordWebhookUrl(raw: string): ParsedDiscordWebhook {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "請輸入 Discord Webhook 網址。" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Webhook 網址格式不正確。" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "僅支援 HTTPS 的 Discord Webhook 網址。" };
  }
  if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) {
    return { ok: false, error: "請貼上乾淨的 Discord Webhook 網址（不可包含額外參數）。" };
  }
  const host = parsed.hostname.toLowerCase();
  if (!DISCORD_WEBHOOK_HOSTS.has(host)) {
    return { ok: false, error: "僅允許 discord.com 或 discordapp.com 的 Webhook 網址。" };
  }
  const match = DISCORD_WEBHOOK_PATH_RE.exec(parsed.pathname);
  if (!match) {
    return { ok: false, error: "Webhook 路徑格式不符合 Discord 官方規範。" };
  }
  const [, webhookId, token] = match;
  const canonicalUrl = `https://discord.com/api/webhooks/${webhookId}/${token}`;
  const preview = `.../webhooks/${webhookId.slice(0, 6)}…/${token.slice(-6)}`;
  return { ok: true, url: canonicalUrl, webhookId, preview };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const keyBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptSecret(plaintext: string, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function decryptSecret(encoded: string, secret: string): Promise<string | null> {
  const parts = encoded.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const iv = base64UrlToBytes(parts[1]);
  const cipher = base64UrlToBytes(parts[2]);
  if (!iv || !cipher || iv.length !== 12) return null;
  try {
    const key = await deriveAesKey(secret);
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      cipher as BufferSource,
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return null;
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Generates a cryptographically uniform 6-digit verification code ("000000"–"999999"). */
export function generateSixDigitCode(): string {
  const buf = new Uint32Array(1);
  const limit = 4_294_000_000; // largest multiple of 1,000,000 <= 2^32
  let val = limit;
  while (val >= limit) {
    crypto.getRandomValues(buf);
    val = buf[0];
  }
  return String(val % 1_000_000).padStart(6, "0");
}

export type AlertDecision = "trigger" | "rearm" | "skip";

/**
 * Pure anti-spam hysteresis decision engine for Watchlist target-price alerts:
 * - "trigger": minPrice <= targetPrice AND (first hit OR new lower price OR cooldown elapsed)
 * - "rearm": minPrice is null or > targetPrice while lastAlertedPrice was previously set
 * - "skip": no action needed
 */
export function evaluatePriceAlertDecision(params: {
  minPrice: number | null;
  targetPrice: number | null;
  lastAlertedAt: string | null;
  lastAlertedPrice: number | null;
  nowMs: number;
  cooldownMs?: number;
}): AlertDecision {
  const { minPrice, targetPrice, lastAlertedAt, lastAlertedPrice, nowMs } = params;
  const cooldownMs = params.cooldownMs ?? DEFAULT_ALERT_COOLDOWN_MS;

  if (targetPrice == null) return "skip";

  if (minPrice == null || minPrice > targetPrice) {
    return lastAlertedPrice != null ? "rearm" : "skip";
  }

  // minPrice <= targetPrice
  if (lastAlertedPrice == null || minPrice < lastAlertedPrice) {
    return "trigger";
  }
  if (!lastAlertedAt) {
    return "trigger";
  }
  const lastMs = Date.parse(lastAlertedAt);
  if (!Number.isFinite(lastMs) || nowMs - lastMs >= cooldownMs) {
    return "trigger";
  }
  return "skip";
}
