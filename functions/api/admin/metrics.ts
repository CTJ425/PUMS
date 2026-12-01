import {
  isSupabaseConfigured,
  privateJsonResponse,
  supabaseFetch,
  verifyAdminSession,
} from "../_lib/supabase.ts";
import type { PagesEnv } from "../_lib/upstream.ts";

export interface ApiMetricsSummary {
  total_events: number;
  api_events: number;
  cron_runs: number;
  error_count: number;
  rate_limit_count: number;
  avg_ms: number;
  p95_ms: number;
  relay_count: number;
}

export interface ApiRouteMetric {
  route: string;
  count: number;
  avg_ms: number;
  max_ms: number;
  errors: number;
}

export interface ApiHourlyBucket {
  hour: string;
  total: number;
  api_count: number;
  errors: number;
  avg_ms: number;
}

export interface ApiLevelBreakdown {
  info: number;
  warn: number;
  error: number;
}

export interface ApiLogEntry {
  id: number;
  ts: string;
  source: "pages" | "cron";
  level: "info" | "warn" | "error";
  event: string;
  route: string | null;
  status: number | null;
  cache: string | null;
  via_relay: boolean | null;
  ms: number | null;
  detail: Record<string, unknown> | null;
}

const ALLOWED_LEVELS = new Set(["info", "warn", "error"]);
const SAFE_EVENT_RE = /^[a-z0-9_]{1,64}$/;

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  const auth = await verifyAdminSession(request, env);
  if (!auth.ok) {
    return privateJsonResponse({ error: auth.reason }, auth.status);
  }
  if (!isSupabaseConfigured(env)) {
    return privateJsonResponse({ error: "Supabase is not configured" }, 503);
  }

  const url = new URL(request.url);
  const rawLevel = url.searchParams.get("level")?.trim().toLowerCase() ?? "";
  const rawEvent = url.searchParams.get("event")?.trim().toLowerCase() ?? "";

  const logFilters: string[] = [
    "select=id,ts,source,level,event,route,status,cache,via_relay,ms,detail",
    "order=ts.desc",
    "limit=100",
  ];
  if (rawLevel && ALLOWED_LEVELS.has(rawLevel)) {
    logFilters.push(`level=eq.${encodeURIComponent(rawLevel)}`);
  }
  if (rawEvent && SAFE_EVENT_RE.test(rawEvent)) {
    logFilters.push(`event=eq.${encodeURIComponent(rawEvent)}`);
  }

  const [metricsRes, logsRes, pushLogsRes] = await Promise.all([
    supabaseFetch<{
      summary: ApiMetricsSummary;
      byRoute: ApiRouteMetric[];
      hourly?: ApiHourlyBucket[];
      byLevel?: ApiLevelBreakdown;
    }>(env, "rpc/get_api_metrics_24h", { method: "POST", body: "{}" }),
    supabaseFetch<ApiLogEntry[]>(env, `api_logs?${logFilters.join("&")}`),
    supabaseFetch<ApiLogEntry[]>(
      env,
      "api_logs?select=id,ts,source,level,event,route,status,cache,via_relay,ms,detail&event=in.(cron_sync,cron_summary,cron_sync_fatal,discord_push_test)&order=ts.desc&limit=50",
    ),
  ]);

  if (!metricsRes.ok || !logsRes.ok) {
    return privateJsonResponse(
      { error: "無法讀取效能監控資料（請確認已執行 0005 migration）。" },
      502,
    );
  }

  const logs = logsRes.data ?? [];
  const pushLogs = pushLogsRes.ok ? (pushLogsRes.data ?? []) : [];
  const fallbackByLevel: ApiLevelBreakdown = logs.reduce(
    (acc, row) => {
      if (row.level === "error") acc.error += 1;
      else if (row.level === "warn") acc.warn += 1;
      else acc.info += 1;
      return acc;
    },
    { info: 0, warn: 0, error: 0 },
  );

  return privateJsonResponse(
    {
      summary: metricsRes.data?.summary ?? {
        total_events: 0,
        api_events: 0,
        cron_runs: 0,
        error_count: 0,
        rate_limit_count: 0,
        avg_ms: 0,
        p95_ms: 0,
        relay_count: 0,
      },
      byRoute: metricsRes.data?.byRoute ?? [],
      hourly: metricsRes.data?.hourly ?? [],
      byLevel: metricsRes.data?.byLevel ?? fallbackByLevel,
      logs,
      pushLogs,
    },
    200,
  );
};
