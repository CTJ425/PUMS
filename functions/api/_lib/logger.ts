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

/**
 * Emit single-line structured JSON logs optimized for Cloudflare Workers/Pages Observability indexing.
 * Never pass secrets or raw Authorization headers here.
 */
export function emitLog(level: LogLevel, payload: StructuredLogPayload): void {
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
}
