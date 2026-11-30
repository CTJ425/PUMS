import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import { normalizeExtra } from "../../shared/extraKeys.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
import type { BenchmarkEntry } from "../../shared/types.ts";
import { fetchMarketBenchmarks } from "../lib/api.ts";

export interface BenchmarkTargetItem {
  itemCode: string;
  itemMainType: string;
  itemSubType?: string | null;
  extra?: Record<string, unknown> | null;
}

const BATCH_SIZE = 4;
const INITIAL_DELAY_MS = 1000;
const INTER_BATCH_DELAY_MS = 650;
const BASE_BACKOFF_MS = 5000;
const MAX_BACKOFF_MS = 20000;
const MAX_RETRIES = 2;
const EAGER_VISIBLE_COUNT = 6;

const STORAGE_KEY = "pums:bench_cache:v1";
const STORAGE_TTL_MS = 6 * 3600 * 1000; // 6 hours L0 persistence
const STORAGE_MAX_ENTRIES = 500;

interface StoredBenchmarkRecord {
  u: number; // updatedAt epoch ms
  a: number | null; // avgPrice30d
  s: number; // sampleDays
}

export function benchmarkKeyOf(item: BenchmarkTargetItem): string {
  return canonicalizeItemKey(
    item.itemMainType,
    item.itemSubType ?? null,
    item.itemCode,
    normalizeExtra(item.extra ?? undefined),
  );
}

// ---------------------------------------------------------------------------
// L0 localStorage persistence (survives F5 reloads, eliminates redundant fetches)
// ---------------------------------------------------------------------------
const entryTimestamps = new Map<string, number>();
let persistTimer: number | null = null;

function hydrateFromStorage(): Map<string, BenchmarkEntry> {
  const map = new Map<string, BenchmarkEntry>();
  if (typeof window === "undefined") return map;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Record<string, StoredBenchmarkRecord>;
    if (!parsed || typeof parsed !== "object") return map;
    const now = Date.now();
    for (const [key, rec] of Object.entries(parsed)) {
      if (!rec || typeof rec.u !== "number" || now - rec.u >= STORAGE_TTL_MS) continue;
      map.set(key, {
        avgPrice30d: rec.a == null ? null : Number(rec.a),
        sampleDays: Number(rec.s) || 0,
      });
      entryTimestamps.set(key, rec.u);
    }
  } catch {
    // Ignore storage read / parse failures
  }
  return map;
}

function schedulePersistToStorage() {
  if (typeof window === "undefined") return;
  if (persistTimer != null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try {
      const now = Date.now();
      const validEntries: Array<[string, StoredBenchmarkRecord]> = [];
      for (const [key, entry] of storeSnapshot) {
        if (entry.rateLimited) continue;
        const ts = entryTimestamps.get(key) ?? now;
        if (now - ts >= STORAGE_TTL_MS) continue;
        validEntries.push([key, { u: ts, a: entry.avgPrice30d, s: entry.sampleDays }]);
      }
      // Keep most recent STORAGE_MAX_ENTRIES (LRU trim)
      validEntries.sort((a, b) => b[1].u - a[1].u);
      const trimmed = validEntries.slice(0, STORAGE_MAX_ENTRIES);
      const out: Record<string, StoredBenchmarkRecord> = {};
      for (const [k, rec] of trimmed) out[k] = rec;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
    } catch {
      // Ignore QuotaExceededError / private-mode storage errors
    }
  }, 400);
}

// ---------------------------------------------------------------------------
// Module-level store & serialized single-flight queue (shared across views)
// ---------------------------------------------------------------------------
let storeSnapshot = hydrateFromStorage();
const pendingQueue = new Map<string, BenchmarkTargetItem>();
const inFlight = new Set<string>();
const retryCounts = new Map<string, number>();
const listeners = new Set<() => void>();

let pumpScheduled = false;
let pumpRunning = false;
let pumpTimer: number | null = null;
let retryTimer: number | null = null;
let generation = 0;
let consecutiveRateLimits = 0;

function notifyListeners() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Map<string, BenchmarkEntry> {
  return storeSnapshot;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function computeBackoffMs(): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, consecutiveRateLimits - 1)));
  return exp + Math.floor(Math.random() * 1000);
}

function scheduleRetry(items: Array<{ key: string; item: BenchmarkTargetItem }>, delayMs: number) {
  if (items.length === 0) return;
  const runGen = generation;
  if (retryTimer != null) {
    window.clearTimeout(retryTimer);
  }
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    if (runGen !== generation) return;
    for (const { key, item } of items) {
      const existing = storeSnapshot.get(key);
      if ((!existing || existing.rateLimited) && !inFlight.has(key)) {
        pendingQueue.set(key, item);
      }
    }
    schedulePump(60);
  }, delayMs);
}

async function pumpQueue() {
  if (pumpRunning) return;
  pumpRunning = true;
  const retryBuffer: Array<{ key: string; item: BenchmarkTargetItem }> = [];
  let hitRateLimitThisRun = false;

  try {
    while (pendingQueue.size > 0) {
      const runGen = generation;
      const batchKeys: string[] = [];
      const batchItems: BenchmarkTargetItem[] = [];

      for (const [key, item] of pendingQueue) {
        pendingQueue.delete(key);
        const existing = storeSnapshot.get(key);
        if (existing && !existing.rateLimited) continue;
        inFlight.add(key);
        batchKeys.push(key);
        batchItems.push(item);
        if (batchItems.length >= BATCH_SIZE) break;
      }

      if (batchItems.length === 0) continue;

      try {
        const result = await fetchMarketBenchmarks(batchItems);
        if (runGen !== generation) {
          for (const k of batchKeys) inFlight.delete(k);
          continue;
        }

        const next = new Map(storeSnapshot);
        let mutated = false;
        let batchHitRateLimit = false;
        const now = Date.now();

        for (let i = 0; i < batchKeys.length; i++) {
          const key = batchKeys[i];
          const item = batchItems[i];
          inFlight.delete(key);

          const entry = result[key];
          if (entry && !entry.rateLimited) {
            next.set(key, entry);
            entryTimestamps.set(key, now);
            retryCounts.delete(key);
            mutated = true;
          } else {
            if (entry?.rateLimited) batchHitRateLimit = true;
            const attempts = (retryCounts.get(key) ?? 0) + 1;
            retryCounts.set(key, attempts);
            if (attempts <= MAX_RETRIES) {
              retryBuffer.push({ key, item });
            } else {
              next.set(key, {
                avgPrice30d: null,
                sampleDays: 0,
                rateLimited: Boolean(entry?.rateLimited),
              });
              mutated = true;
            }
          }
        }

        if (mutated) {
          storeSnapshot = next;
          notifyListeners();
          schedulePersistToStorage();
        }

        if (batchHitRateLimit) {
          // Global 429 brake: stop hammering subsequent batches immediately
          consecutiveRateLimits += 1;
          hitRateLimitThisRun = true;
          break;
        } else {
          consecutiveRateLimits = 0;
        }
      } catch {
        for (const k of batchKeys) inFlight.delete(k);
        if (runGen !== generation) continue;

        const next = new Map(storeSnapshot);
        let mutated = false;
        for (let i = 0; i < batchKeys.length; i++) {
          const key = batchKeys[i];
          const item = batchItems[i];
          const attempts = (retryCounts.get(key) ?? 0) + 1;
          retryCounts.set(key, attempts);
          if (attempts <= MAX_RETRIES) {
            retryBuffer.push({ key, item });
          } else {
            next.set(key, { avgPrice30d: null, sampleDays: 0, rateLimited: true });
            mutated = true;
          }
        }
        if (mutated) {
          storeSnapshot = next;
          notifyListeners();
        }
        consecutiveRateLimits += 1;
        hitRateLimitThisRun = true;
        break;
      }

      if (pendingQueue.size > 0) {
        await sleep(INTER_BATCH_DELAY_MS);
      }
    }
  } finally {
    pumpRunning = false;
    if (hitRateLimitThisRun) {
      const backoff = computeBackoffMs();
      if (retryBuffer.length > 0) {
        scheduleRetry(retryBuffer, backoff);
      } else if (pendingQueue.size > 0) {
        schedulePump(backoff);
      }
    } else if (pendingQueue.size > 0) {
      schedulePump(INTER_BATCH_DELAY_MS);
    } else if (retryBuffer.length > 0) {
      scheduleRetry(retryBuffer, BASE_BACKOFF_MS);
    }
  }
}

function schedulePump(delayMs = INITIAL_DELAY_MS) {
  if (pumpRunning || pumpScheduled || pendingQueue.size === 0) return;
  pumpScheduled = true;
  if (pumpTimer != null) window.clearTimeout(pumpTimer);
  pumpTimer = window.setTimeout(() => {
    pumpScheduled = false;
    pumpTimer = null;
    void pumpQueue();
  }, delayMs);
}

/** Sync a 30-day timeseries summary fetched in ItemInspector back into the shared card store & L0 cache. */
export function upsertBenchmarkEntry(item: BenchmarkTargetItem, entry: BenchmarkEntry) {
  if (!item.itemCode || !item.itemMainType) return;
  const key = benchmarkKeyOf(item);
  retryCounts.delete(key);
  pendingQueue.delete(key);
  const prev = storeSnapshot.get(key);
  if (
    prev &&
    prev.avgPrice30d === entry.avgPrice30d &&
    prev.sampleDays === entry.sampleDays &&
    !prev.rateLimited
  ) {
    return;
  }
  const next = new Map(storeSnapshot);
  next.set(key, { avgPrice30d: entry.avgPrice30d, sampleDays: entry.sampleDays });
  entryTimestamps.set(key, Date.now());
  storeSnapshot = next;
  notifyListeners();
  schedulePersistToStorage();
}

/** Re-enqueue items previously marked `rateLimited: true` so the user can retry without full reload. */
export function retryRateLimitedBenchmarks(targets: ReadonlyArray<BenchmarkTargetItem>) {
  let changed = false;
  const next = new Map(storeSnapshot);
  for (const item of targets) {
    const key = benchmarkKeyOf(item);
    const existing = next.get(key);
    if (existing?.rateLimited && !inFlight.has(key)) {
      next.delete(key);
      retryCounts.delete(key);
      pendingQueue.set(key, {
        itemCode: item.itemCode,
        itemMainType: item.itemMainType,
        itemSubType: item.itemSubType ?? null,
        extra: item.extra ?? null,
      });
      changed = true;
    }
  }
  if (changed) {
    consecutiveRateLimits = 0;
    storeSnapshot = next;
    notifyListeners();
    schedulePump(50);
  }
}

/** Clear only rate-limited entries so manual list refresh preserves valid 30-day averages. */
export function clearRateLimitedBenchmarks() {
  let changed = false;
  const next = new Map(storeSnapshot);
  for (const [key, entry] of next) {
    if (entry.rateLimited && !inFlight.has(key)) {
      next.delete(key);
      retryCounts.delete(key);
      changed = true;
    }
  }
  if (changed) {
    consecutiveRateLimits = 0;
    storeSnapshot = next;
    notifyListeners();
  }
}

/** Reset shared client benchmark cache (hard reset). */
export function clearBenchmarkCache() {
  generation += 1;
  consecutiveRateLimits = 0;
  pendingQueue.clear();
  inFlight.clear();
  retryCounts.clear();
  entryTimestamps.clear();
  if (pumpTimer != null) {
    window.clearTimeout(pumpTimer);
    pumpTimer = null;
  }
  if (retryTimer != null) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
  pumpScheduled = false;
  storeSnapshot = new Map();
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
  notifyListeners();
}

/**
 * Observe `[data-bench-key]` children inside `containerRef` so offscreen list cards wait until
 * scrolled near the viewport before requesting 30-day benchmarks (reducing burst rate-limits).
 */
export function useVisibleBenchmarkKeys(
  containerRef: RefObject<HTMLElement | null>,
  listSignature: string,
): ReadonlySet<string> {
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === "undefined") return;

    const obs = new IntersectionObserver(
      (entries) => {
        const newlyVisible: string[] = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const key = (entry.target as HTMLElement).dataset.benchKey;
          if (key) {
            newlyVisible.push(key);
            obs.unobserve(entry.target);
          }
        }
        if (newlyVisible.length > 0) {
          setVisibleKeys((prev) => {
            let anyAdded = false;
            const next = new Set(prev);
            for (const k of newlyVisible) {
              if (!next.has(k)) {
                next.add(k);
                anyAdded = true;
              }
            }
            return anyAdded ? next : prev;
          });
        }
      },
      { rootMargin: "240px 0px" },
    );

    const nodes = container.querySelectorAll<HTMLElement>("[data-bench-key]");
    nodes.forEach((el) => obs.observe(el));

    return () => obs.disconnect();
  }, [containerRef, listSignature]);

  return visibleKeys;
}

/**
 * Lazily batch-fetches and shares 30-day exact-variant historical averages for visible rows via a
 * single-flight serialized queue with localStorage L0 persistence and global 429 backoff.
 */
export function useBenchmarks(
  items: ReadonlyArray<BenchmarkTargetItem>,
  visibleKeys?: ReadonlySet<string>,
) {
  const cache = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const enqueueTargets = useMemo(() => {
    if (!visibleKeys) return items;
    return items.filter((item, idx) => idx < EAGER_VISIBLE_COUNT || visibleKeys.has(benchmarkKeyOf(item)));
  }, [items, visibleKeys]);

  useEffect(() => {
    let added = false;
    for (const item of enqueueTargets) {
      if (!item.itemCode || !item.itemMainType) continue;
      const key = benchmarkKeyOf(item);
      const cached = storeSnapshot.get(key);
      if (cached && !cached.rateLimited) continue;
      if (inFlight.has(key) || pendingQueue.has(key)) continue;
      if ((retryCounts.get(key) ?? 0) > MAX_RETRIES) continue;

      pendingQueue.set(key, {
        itemCode: item.itemCode,
        itemMainType: item.itemMainType,
        itemSubType: item.itemSubType ?? null,
        extra: item.extra ?? null,
      });
      added = true;
    }
    if (added) {
      schedulePump(INITIAL_DELAY_MS);
    }
  }, [enqueueTargets, cache]);

  return cache;
}
