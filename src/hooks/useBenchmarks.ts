import { useEffect, useMemo, useRef, useState } from "react";
import type { BenchmarkEntry } from "../../shared/types.ts";
import { fetchMarketBenchmarks } from "../lib/api.ts";

export interface BenchmarkTargetItem {
  itemCode: string;
  itemMainType: string;
  itemSubType?: string | null;
}

const BATCH_SIZE = 5;
const INITIAL_DELAY_MS = 300;
const INTER_BATCH_DELAY_MS = 450;
const RETRY_DELAY_MS = 1600;
const MAX_RETRIES = 2;

/**
 * Lazily batch-fetches and caches 30-day historical daily-median averages for visible rows
 * with gentle sequential pacing and retry on transient upstream throttling.
 */
export function useBenchmarks(items: ReadonlyArray<BenchmarkTargetItem>) {
  const [cache, setCache] = useState<Map<string, BenchmarkEntry>>(() => new Map());
  const retryCountsRef = useRef<Map<string, number>>(new Map());
  const [retryTick, setRetryTick] = useState(0);

  const missingKey = useMemo(() => {
    const missing: BenchmarkTargetItem[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (!item.itemCode || seen.has(item.itemCode) || cache.has(item.itemCode)) continue;
      if ((retryCountsRef.current.get(item.itemCode) ?? 0) > MAX_RETRIES) continue;
      seen.add(item.itemCode);
      missing.push(item);
    }
    return JSON.stringify(missing.slice(0, 30));
  }, [items, cache, retryTick]);

  useEffect(() => {
    const missing = JSON.parse(missingKey) as BenchmarkTargetItem[];
    if (missing.length === 0) return;

    const controller = new AbortController();
    let retryTimer: number | null = null;

    const waitMs = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, ms);
        controller.signal.addEventListener("abort", () => {
          window.clearTimeout(timer);
          resolve();
        }, { once: true });
      });

    void (async () => {
      await waitMs(INITIAL_DELAY_MS);
      let hadUnresolved = false;

      for (let i = 0; i < missing.length; i += BATCH_SIZE) {
        if (controller.signal.aborted) return;
        const slice = missing.slice(i, i + BATCH_SIZE);
        try {
          const result = await fetchMarketBenchmarks(slice, controller.signal);
          if (controller.signal.aborted) return;

          const resolvedEntries: Array<[string, BenchmarkEntry]> = [];
          for (const reqItem of slice) {
            const entry = result[reqItem.itemCode];
            if (entry) {
              resolvedEntries.push([reqItem.itemCode, entry]);
            } else {
              const attempts = (retryCountsRef.current.get(reqItem.itemCode) ?? 0) + 1;
              retryCountsRef.current.set(reqItem.itemCode, attempts);
              if (attempts <= MAX_RETRIES) {
                hadUnresolved = true;
              } else {
                // Max retries reached — mark unavailable cleanly without permanent infinite retries
                resolvedEntries.push([reqItem.itemCode, { avgPrice30d: null, sampleDays: 0 }]);
              }
            }
          }

          if (resolvedEntries.length > 0) {
            setCache((prev) => {
              const next = new Map(prev);
              for (const [k, v] of resolvedEntries) next.set(k, v);
              return next;
            });
          }
        } catch {
          if (controller.signal.aborted) return;
          hadUnresolved = true;
          break;
        }
        if (i + BATCH_SIZE < missing.length) {
          await waitMs(INTER_BATCH_DELAY_MS);
        }
      }

      if (hadUnresolved && !controller.signal.aborted) {
        retryTimer = window.setTimeout(() => {
          if (!controller.signal.aborted) setRetryTick((t) => t + 1);
        }, RETRY_DELAY_MS);
      }
    })();

    return () => {
      controller.abort();
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [missingKey]);

  return cache;
}
