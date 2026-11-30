import type { PagesEnv } from "./upstream.ts";

export type LogLevel = "info" | "warn" | "error";

export interface StructuredLogPayload {
  event: string;
  route?: string;
  cache?: string;
  status?: number;
  ms?: number;
  reason?: string;
  upstreamStatus?: number;
  viaRelay?: boolean;
  [key: string]: unknown;
}

interface WaitUntilLike {
  waitUntil(promise: Promise<unknown>): void;
}

const MAX_DB_LOGS_PER_MIN = 30;
const DB_LOG_BACKOFF_MS = 60_000;

let logWindowStart = 0;
let logWindowCount = 0;
let dbLogBackoffUntil = 0;

function shouldPersistToSupabase(level: LogLevel, payload: StructuredLogPayload): boolean {
  if (level === "warn" || level === "error") return true;
  if ((payload.status ?? 200) >= 400) return true;
  if ((payload.ms ?? 0) >= 500) return true;
  // Skip high-volume fast cache hits and duplicate STALE-REVALIDATING outer logs
  if (payload.cache === "EDGE-HIT") return false;
  if (payload.cache === "KV-HIT") return false;
  if (payload.event === "api_proxy" && payload.cache === "STALE-REVALIDATING") return false;
  return true;
}

function sanitizeDetail(payload: StructuredLogPayload): Record<string, unknown> | null {
  const skipKeys = new Set(["event", "route", "cache", "status", "ms", "viaRelay"]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (skipKeys.has(k) || v === undefined) continue;
    if (typeof v === "string") {
      // Never persist webhook URLs or tokens
      if (v.includes("discord.com/api/webhooks/")) continue;
      out[k] = v.length > 256 ? `${v.slice(0, 256)}…` : v;
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    }
  }
  if (Object.keys(out).length === 0) return null;
  const serialized = JSON.stringify(out);
  return serialized.length <= 2048 ? out : null;
}

function enqueueSupabaseLog(
  level: LogLevel,
  payload: StructuredLogPayload,
  env: PagesEnv,
  ctx: WaitUntilLike,
): void {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseUrl || !serviceKey) return;
  if (!shouldPersistToSupabase(level, payload)) return;

  const now = Date.now();
  if (now < dbLogBackoffUntil) return;
  if (now - logWindowStart >= 60_000) {
    logWindowStart = now;
    logWindowCount = 0;
  }
  if (logWindowCount >= MAX_DB_LOGS_PER_MIN) return;
  logWindowCount += 1;

  const row = {
    ts: new Date(now).toISOString(),
    source: "pages",
    level,
    event: String(payload.event).slice(0, 64),
    route: payload.route ? String(payload.route).slice(0, 96) : null,
    status: typeof payload.status === "number" ? Math.trunc(payload.status) : null,
    cache: payload.cache ? String(payload.cache).slice(0, 48) : null,
    via_relay: typeof payload.viaRelay === "boolean" ? payload.viaRelay : null,
    ms: typeof payload.ms === "number" ? Math.max(0, Math.trunc(payload.ms)) : null,
    detail: sanitizeDetail(payload),
  };

  const headers: Record<string, string> = {
    apikey: serviceKey,
    ...(serviceKey.startsWith("sb_") ? {} : { Authorization: `Bearer ${serviceKey}` }),
    "Content-Type": "application/json",
    Prefer: "return=minimal",
  };

  ctx.waitUntil(
    fetch(`${baseUrl}/rest/v1/api_logs`, {
      method: "POST",
      headers,
      body: JSON.stringify([row]),
      signal: AbortSignal.timeout(4000),
    })
      .then((res) => {
        if (res.status === 429 || res.status >= 500) {
          dbLogBackoffUntil = Date.now() + DB_LOG_BACKOFF_MS;
        }
      })
      .catch(() => {
        dbLogBackoffUntil = Date.now() + DB_LOG_BACKOFF_MS;
      }),
  );
}

/**
 * Emit single-line structured JSON logs optimized for Cloudflare Workers/Pages Observability indexing,
 * and optionally persist sampled/important events to Supabase `public.api_logs` via `ctx.waitUntil`.
 */
export function emitLog(
  level: LogLevel,
  payload: StructuredLogPayload,
  env?: PagesEnv,
  ctx?: WaitUntilLike,
): void {
  const record = {
    ts: new Date().toISOString(),
    level,
    ...payload,
  };
  const line = JSON.stringify(record);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }

  if (env && ctx) {
    enqueueSupabaseLog(level, payload, env, ctx);
  }
}
