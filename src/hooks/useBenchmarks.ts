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
const INITIAL_DELAY_MS = 220;
const INTER_BATCH_DELAY_MS = 650;
const RETRY_DELAY_MS = 2200;
const MAX_RETRIES = 2;
const EAGER_VISIBLE_COUNT = 6;

export function benchmarkKeyOf(item: BenchmarkTargetItem): string {
  return canonicalizeItemKey(
    item.itemMainType,
    item.itemSubType ?? null,
    item.itemCode,
    normalizeExtra(item.extra ?? undefined),
  );
}

// ---------------------------------------------------------------------------
// Module-level store & serialized single-flight queue (shared across views)
// ---------------------------------------------------------------------------
let storeSnapshot = new Map<string, BenchmarkEntry>();
const pendingQueue = new Map<string, BenchmarkTargetItem>();
const inFlight = new Set<string>();
const retryCounts = new Map<string, number>();
const listeners = new Set<() => void>();

let pumpScheduled = false;
let pumpRunning = false;
let pumpTimer: number | null = null;
let retryTimer: number | null = null;
let generation = 0;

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

function scheduleRetry(items: Array<{ key: string; item: BenchmarkTargetItem }>) {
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
  }, RETRY_DELAY_MS);
}

async function pumpQueue() {
  if (pumpRunning) return;
  pumpRunning = true;
  const retryBuffer: Array<{ key: string; item: BenchmarkTargetItem }> = [];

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

        for (let i = 0; i < batchKeys.length; i++) {
          const key = batchKeys[i];
          const item = batchItems[i];
          inFlight.delete(key);

          const entry = result[key];
          if (entry && !entry.rateLimited) {
            next.set(key, entry);
            retryCounts.delete(key);
            mutated = true;
          } else {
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
      }

      if (pendingQueue.size > 0) {
        await sleep(INTER_BATCH_DELAY_MS);
      }
    }
  } finally {
    pumpRunning = false;
    if (pendingQueue.size > 0) {
      schedulePump(INTER_BATCH_DELAY_MS);
    } else if (retryBuffer.length > 0) {
      scheduleRetry(retryBuffer);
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

/** Sync a 30-day timeseries summary fetched in ItemInspector back into the shared card store. */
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
  storeSnapshot = next;
  notifyListeners();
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
    storeSnapshot = next;
    notifyListeners();
  }
}

/** Reset shared client benchmark cache (hard reset). */
export function clearBenchmarkCache() {
  generation += 1;
  pendingQueue.clear();
  inFlight.clear();
  retryCounts.clear();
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
 * single-flight serialized queue (Option A parity with ItemInspector).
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
