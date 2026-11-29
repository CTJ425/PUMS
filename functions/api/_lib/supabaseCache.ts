import type { SpotlightResponse } from "../../../shared/spotlight.ts";
import type { BenchmarkEntry } from "../../../shared/types.ts";
import { isSupabaseConfigured, supabaseFetch } from "./supabase.ts";
import type { PagesEnv } from "./upstream.ts";

export interface BenchmarkCacheRow {
  canonical_key: string;
  avg_price_30d: number | null;
  sample_days: number;
  updated_at: string;
}

export interface SpotlightSnapshotRow {
  scope_key?: string;
  payload: SpotlightResponse;
  fetched_at: string;
}

function encodePostgrestInList(values: readonly string[]): string {
  const quoted = values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  return encodeURIComponent(`(${quoted.join(",")})`);
}

/**
 * Batch-read benchmark cache entries from Supabase in 1 subrequest.
 * Returns a Map keyed by canonical_key (silently returns empty Map if unconfigured or table missing).
 */
export async function getBenchmarkCacheBatch(
  env: PagesEnv,
  canonicalKeys: readonly string[],
): Promise<Map<string, { entry: BenchmarkEntry; updatedAtMs: number }>> {
  const result = new Map<string, { entry: BenchmarkEntry; updatedAtMs: number }>();
  if (!isSupabaseConfigured(env) || canonicalKeys.length === 0) return result;

  const query = `benchmark_cache?canonical_key=in.${encodePostgrestInList(canonicalKeys)}&select=canonical_key,avg_price_30d,sample_days,updated_at`;
  const res = await supabaseFetch<BenchmarkCacheRow[]>(env, query, { method: "GET" });
  if (!res.ok || !Array.isArray(res.data)) return result;

  for (const row of res.data) {
    const updatedAtMs = Date.parse(row.updated_at);
    if (!Number.isFinite(updatedAtMs)) continue;
    result.set(row.canonical_key, {
      entry: {
        avgPrice30d: row.avg_price_30d == null ? null : Number(row.avg_price_30d),
        sampleDays: Number(row.sample_days) || 0,
      },
      updatedAtMs,
    });
  }
  return result;
}

/**
 * Batch-upsert benchmark cache entries into Supabase in 1 subrequest.
 */
export async function upsertBenchmarkCacheBatch(
  env: PagesEnv,
  entries: ReadonlyArray<{ canonicalKey: string; entry: BenchmarkEntry }>,
): Promise<void> {
  if (!isSupabaseConfigured(env) || entries.length === 0) return;

  const nowIso = new Date().toISOString();
  const payload = entries.map(({ canonicalKey, entry }) => ({
    canonical_key: canonicalKey,
    avg_price_30d: entry.avgPrice30d == null ? null : Math.round(entry.avgPrice30d),
    sample_days: entry.sampleDays,
    updated_at: nowIso,
  }));

  await supabaseFetch(env, "benchmark_cache?on_conflict=canonical_key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

/**
 * Read a single Spotlight snapshot from Supabase in 1 subrequest.
 */
export async function getSpotlightSnapshot(
  env: PagesEnv,
  scopeKey: string,
): Promise<{ payload: SpotlightResponse; fetchedAtMs: number } | null> {
  if (!isSupabaseConfigured(env)) return null;

  const query = `spotlight_snapshots?scope_key=eq.${encodeURIComponent(scopeKey)}&select=payload,fetched_at&limit=1`;
  const res = await supabaseFetch<SpotlightSnapshotRow[]>(env, query, { method: "GET" });
  if (!res.ok || !Array.isArray(res.data) || res.data.length === 0) return null;

  const row = res.data[0];
  if (!row?.payload || !Array.isArray(row.payload.variants)) return null;
  const fetchedAtMs = Date.parse(row.fetched_at || row.payload.fetchedAt);
  if (!Number.isFinite(fetchedAtMs)) return null;

  return { payload: row.payload, fetchedAtMs };
}

/**
 * Upsert a Spotlight snapshot into Supabase in 1 subrequest.
 */
export async function upsertSpotlightSnapshot(
  env: PagesEnv,
  scopeKey: string,
  payload: SpotlightResponse,
): Promise<void> {
  if (!isSupabaseConfigured(env)) return;

  await supabaseFetch(env, "spotlight_snapshots?on_conflict=scope_key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      scope_key: scopeKey,
      payload,
      fetched_at: payload.fetchedAt || new Date().toISOString(),
    }),
  }).catch(() => {});
}
